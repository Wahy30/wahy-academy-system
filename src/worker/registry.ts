// تسجيل الوحدات والتحقق منها وقت التشغيل (قبل ما أي طلب يتخدم).
// أي مخالفة للعقد = RegistrationError والـ Worker مبيقومش.
import { GUARD_NAMES, type DailyHook, type PeriodicHook, type EventHandler, type GuardName, type HttpMethod, type JobRunner, type ModuleImpl, type RouteDef, type RouteGuard } from '../contracts/module';
import { isEventName, type EventName } from '../contracts/events';
import { isPermission, PUBLIC, PUBLIC_GUARDED } from '../contracts/permissions';
import { INFRA_TABLES } from './tx';

export class RegistrationError extends Error {}

export interface HandlerBinding {
  module: ModuleImpl;
  /** <module>.<handler> — المفتاح في event_handlers_done. */
  key: string;
  fn: EventHandler<any>;
}

export interface Runtime {
  modules: ModuleImpl[];
  routes: { module: ModuleImpl; route: RouteDef }[];
  handlersByEvent: Map<EventName, HandlerBinding[]>;
  jobs: Map<string, { module: ModuleImpl; fn: JobRunner }>;
  daily: { module: ModuleImpl; key: string; fn: DailyHook }[];
  every5m: { module: ModuleImpl; key: string; fn: PeriodicHook }[];
  guards: Map<GuardName, RouteGuard>;
}

const METHODS: readonly HttpMethod[] = ['GET', 'POST', 'PATCH', 'DELETE'];
/** الوحدة الوحيدة اللي ليها تدّعي جداول البنية التحتية — وبرضه مش بتكتبها بـ tx.run. */
const CORE = 'core';

export function buildRuntime(modules: ModuleImpl[]): Runtime {
  const rt: Runtime = { modules, routes: [], handlersByEvent: new Map(), jobs: new Map(), daily: [], every5m: [], guards: new Map() };

  // وحدة متسجلة مرتين ← خطأ واضح قبل أي حاجة تانية.
  const seen = new Set<string>();
  for (const m of modules) {
    if (m.def?.name && seen.has(m.def.name)) throw new RegistrationError(`module "${m.def.name}": duplicate module`);
    if (m.def?.name) seen.add(m.def.name);
  }

  // الـ guards الأول، عشان أي route يلاقي تنفيذ guard من أي وحدة.
  for (const m of modules) {
    for (const [name, fn] of Object.entries(m.guards ?? {})) {
      const where = `module "${m.def?.name}"`;
      if (!(GUARD_NAMES as readonly string[]).includes(name)) throw new RegistrationError(`${where}: unknown guard "${name}"`);
      if (typeof fn !== 'function') throw new RegistrationError(`${where}: guard "${name}" is not a function`);
      if (rt.guards.has(name as GuardName)) throw new RegistrationError(`${where}: guard "${name}" already implemented`);
      rt.guards.set(name as GuardName, fn);
    }
  }
  const names = new Set<string>();

  // جداول مشتركة: وحدة بتعلن إنها بتكتب في جدول مملوك لوحدة تانية — بيتحقق بعد اكتمال الملكية.
  const sharedWrites: { where: string; table: string; own: string[]; append: string }[] = [];
  // دوال الإضافة المعلنة: "<module>.<name>" → الجدول اللي بتكتب فيه فعلاً (بيتحقق منه وقت البناء).
  const appenders = new Map<string, string>();
  for (const m of modules) for (const [name, a] of Object.entries(m.appenders ?? {})) {
    const key = `${m.def?.name}.${name}`;
    if (appenders.has(key)) throw new RegistrationError(`appender "${key}" already declared`);
    appenders.set(key, a.table.toLowerCase());
  }
  const tableOwner = new Map<string, string>();
  const routeKeys = new Set<string>();

  for (const m of modules) {
    const d = m.def;
    const where = `module "${d?.name}"`;
    if (!d || !d.name || !/^[a-z][a-zA-Z0-9]*$/.test(d.name)) throw new RegistrationError(`${where}: invalid name`);
    if (names.has(d.name)) throw new RegistrationError(`${where}: duplicate module`);
    names.add(d.name);

    for (const t of d.tables) {
      const tl = t.toLowerCase();
      if ((INFRA_TABLES as readonly string[]).includes(tl) && d.name !== CORE) {
        throw new RegistrationError(`${where}: table "${t}" belongs to core infrastructure`);
      }
      const owner = tableOwner.get(tl);
      if (owner) throw new RegistrationError(`${where}: table "${t}" already owned by "${owner}"`);
      tableOwner.set(tl, d.name);
    }

    for (const a of d.appends ?? []) sharedWrites.push({ where, table: a.table.toLowerCase(), own: d.tables.map((x) => x.toLowerCase()), append: a.append });
    for (const e of d.emits) if (!isEventName(e)) throw new RegistrationError(`${where}: unknown emitted event "${e}"`);

    for (const r of d.routes) {
      const rw = `${where} route ${r.method} ${r.path}`;
      if (!METHODS.includes(r.method)) throw new RegistrationError(`${rw}: invalid method`);
      if (!r.path || !r.path.startsWith('/')) throw new RegistrationError(`${rw}: path must start with "/"`);
      const perm = (r as { permission?: unknown }).permission;
      if (perm === undefined || perm === null || perm === '') {
        throw new RegistrationError(`${rw}: missing permission`);
      }
      if (perm === PUBLIC) {
        if (r.method !== 'GET') throw new RegistrationError(`${rw}: public routes must be GET`);
      } else if (perm === PUBLIC_GUARDED) {
        if (!r.guard) throw new RegistrationError(`${rw}: public_guarded requires a guard`);
        if (!(GUARD_NAMES as readonly string[]).includes(r.guard)) throw new RegistrationError(`${rw}: unknown guard "${String(r.guard)}"`);
        if (!rt.guards.has(r.guard)) throw new RegistrationError(`${rw}: guard "${r.guard}" has no implementation registered`);
      } else if (!isPermission(perm)) {
        throw new RegistrationError(`${rw}: unknown permission "${String(perm)}"`);
      }
      if (r.guard !== undefined && perm !== PUBLIC_GUARDED) {
        throw new RegistrationError(`${rw}: guard allowed only on public_guarded routes`);
      }
      if (/audit/i.test(r.path) && r.method !== 'GET') {
        throw new RegistrationError(`${rw}: audit_log is append-only; no write routes on it`);
      }
      if (typeof m.api?.[r.handler] !== 'function') throw new RegistrationError(`${rw}: handler "${r.handler}" not found in api`);
      const k = `${r.method} ${r.path}`;
      if (routeKeys.has(k)) throw new RegistrationError(`${rw}: duplicate route`);
      routeKeys.add(k);
      rt.routes.push({ module: m, route: r });
    }

    for (const [event, handlerName] of Object.entries(d.handles)) {
      if (!isEventName(event)) throw new RegistrationError(`${where}: handles unknown event "${event}"`);
      const fn = handlerName ? m.handlers?.[handlerName] : undefined;
      if (typeof fn !== 'function') throw new RegistrationError(`${where}: handler "${handlerName}" for "${event}" not found`);
      const list = rt.handlersByEvent.get(event) ?? [];
      list.push({ module: m, key: `${d.name}.${handlerName}`, fn });
      rt.handlersByEvent.set(event, list);
    }

    for (const [type, fn] of Object.entries(m.jobs ?? {})) {
      if (rt.jobs.has(type)) throw new RegistrationError(`${where}: job type "${type}" already registered`);
      rt.jobs.set(type, { module: m, fn });
    }
    for (const [name, fn] of Object.entries(m.daily ?? {})) {
      rt.daily.push({ module: m, key: `${d.name}.${name}`, fn });
    }
    for (const [name, fn] of Object.entries(m.every5m ?? {})) {
      if (typeof fn !== 'function') throw new RegistrationError(`${where}: every5m hook "${name}" is not a function`);
      rt.every5m.push({ module: m, key: `${d.name}.${name}`, fn });
    }
  }
  // جدول مشترك لازم يكون مملوك لوحدة تانية فعلاً (مش ملك الوحدة اللي بتعلن الكتابة فيه) — وإلا يبقى تهريب ملكية.
  for (const w of sharedWrites) {
    if (w.own.includes(w.table)) throw new RegistrationError(`${w.where}: table "${w.table}" is already its own; use tables, not appends`);
    if (!tableOwner.has(w.table)) throw new RegistrationError(`${w.where}: shared table "${w.table}" is not owned by any module`);
    const declared = appenders.get(w.append);
    if (!declared) throw new RegistrationError(`${w.where}: appender "${w.append}" is not declared by any module`);
    if (declared !== w.table) throw new RegistrationError(`${w.where}: appender "${w.append}" writes "${declared}", not "${w.table}"`);
  }

  return rt;
}
