// كل الوحدات المسجلة. وحدة جديدة = سطر هنا (والتسجيل بيتحقق من عقدها).
import type { ModuleImpl } from '../contracts/module';
import { module as core } from '../modules/core/module';
import { module as families } from '../modules/families/module';
import { module as pipeline } from '../modules/pipeline/module';
import { module as teachers } from '../modules/teachers/module';
import { module as trials } from '../modules/trials/module';
import { module as tasks } from '../modules/tasks/module';
import { module as subscriptions } from '../modules/subscriptions/module';
import { module as reports } from '../modules/reports/module';

import { module as meta } from '../modules/meta/module';

import { module as billing } from '../modules/billing/module';
import { module as conversations } from '../modules/conversations/module';
import { module as assistant } from '../modules/assistant/module';
import { module as paylinks } from '../modules/paylinks/module';
import { module as email } from '../modules/email/module';
import { module as portal } from '../modules/portal/module';
import { module as chatter } from '../modules/chatter/module';

export const MODULES: ModuleImpl[] = [core, families, pipeline, teachers, trials, subscriptions, tasks, reports, meta, billing, conversations, assistant, paylinks, email, portal, chatter];
