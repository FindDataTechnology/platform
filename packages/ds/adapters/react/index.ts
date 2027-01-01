/**
 * @ds/ui —— 业务代码 import 的唯一入口。
 *
 * 业务页面只认这个文件；底座是 antd 还是别的东西由 adapters/ 内部决定。
 * 迁移工具（packs/ds-migrate）把 `import { Button } from 'antd'` 改写成 `import { Button } from '@ds/ui'`，
 * 改完能不能跑，交给 tsc + lint 闸门，不靠肉眼。
 *
 * 为什么每个组件都过 withTelemetry：这里是全部组件的唯一出口，包一层就等于「所有页面都自带感应」，
 * 业务代码不需要为观测做任何事。挂载发 render、越界发 violation 由这一层统一负责；
 * 交互事件（press/toggle/…）由组件在语义点上自己发，因为只有它知道那一下代表什么。
 */
import * as C from './commodity';
import * as P from './patterns';
import * as T from './textarea';
import { withTelemetry } from './telemetry';

export const Button = withTelemetry('Button', C.Button);
export const Input = withTelemetry('Input', C.Input);
export const Textarea = withTelemetry('Textarea', T.Textarea);
export const Select = withTelemetry('Select', C.Select);
export const DatePicker = withTelemetry('DatePicker', C.DatePicker);
export const Modal = withTelemetry('Modal', C.Modal);
export const Table = withTelemetry('Table', C.Table);
export const Switch = withTelemetry('Switch', C.Switch);

export const Tag = withTelemetry('Tag', P.Tag);
export const Empty = withTelemetry('Empty', P.Empty);
export const Card = withTelemetry('Card', P.Card);
export const Text = withTelemetry('Text', P.Text);
export const Stack = withTelemetry('Stack', P.Stack);
export const Divider = withTelemetry('Divider', P.Divider);
export const FormField = withTelemetry('FormField', P.FormField);
export const Checkbox = withTelemetry('Checkbox', P.Checkbox);
export const Pagination = withTelemetry('Pagination', P.Pagination);
export const Spinner = withTelemetry('Spinner', P.Spinner);

export { DSProvider } from './provider';
export { createTelemetry, contractViolations, useTelemetry } from './telemetry';
export type { DsEvent, Sink, TelemetryConfig, Telemetry } from './telemetry';
export type * from '../../generated/react-props';
