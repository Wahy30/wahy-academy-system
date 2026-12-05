// الشاتر الموحد — أساس لكل الموديولات (طلب أحمد 3 ديسمبر 2026). مفيش منطق أعمال هنا: قراءة/كتابة خط زمني بس.
import type { ModuleDef, ModuleImpl } from '../../contracts/module';
import * as api from './api';
import { appendSystemMessage } from './service';

export const def: ModuleDef = {
  name: 'chatter',
  routes: [
    { method: 'GET', path: '/chatter/:entityType/:entityId', handler: 'list', permission: 'chatter.read' },
    { method: 'POST', path: '/chatter/:entityType/:entityId', handler: 'post', permission: 'chatter.post' },
  ],
  tables: ['entity_messages', 'entity_activities'],
  emits: [],
  handles: {},
};

export const module: ModuleImpl = { def, api: api as unknown as ModuleImpl['api'], appenders: { systemMessage: { table: 'entity_messages', fn: appendSystemMessage } } };
