/**
 * 适配器 = 我们与 antd 之间唯一的缝。
 *
 * 规则（由 scripts/check-adapters.mjs 强制）：
 *   1. 全仓只有 adapters/ 下允许 import "antd"；业务代码 import 了就是 DS007。
 *   2. 适配器的 props 必须是 generated/react-props.ts 里生成的类型 —— 也就是契约。
 *      antd 的 type/ghost/status/... 在这里根本不是一个可以传的东西。
 *   3. 不许 {...rest} 透传。透传一次，契约就废了。
 */
import * as React from 'react';
import dayjs from 'dayjs';
import {
  Button as AntButton,
  Input as AntInput,
  Select as AntSelect,
  DatePicker as AntDatePicker,
  Modal as AntModal,
  Table as AntTable,
  Switch as AntSwitch,
} from 'antd';
import { useEmit } from './telemetry';
import type {
  ButtonProps,
  InputProps,
  SelectProps,
  DatePickerProps,
  ModalProps,
  TableProps,
  SwitchProps,
} from '../../generated/react-props';

/* ---------- 语义映射：只有这一张表是我们写的，全部是常量 ---------- */

// danger 是「实心危险操作」，不是 antd 的 danger 描边按钮：两套实现必须长得一样，
// 否则契约里的 variant 就只是同一个名字下的两种东西。
const BTN_TYPE = { primary: 'primary', secondary: 'default', ghost: 'text', danger: 'primary' } as const;
const SIZE = { sm: 'small', md: 'middle', lg: 'large' } as const;
const STATUS = { default: undefined, error: 'error' } as const;
const MODAL_WIDTH = { sm: 420, md: 560, lg: 760 } as const;
const TABLE_SIZE = { compact: 'small', normal: 'middle' } as const;
// 行数只发分桶，不发精确值：精确行数会泄漏业务规模，分桶足够决定「要不要虚拟滚动」
const bucket = (n: number) => (n === 0 ? '0' : n < 10 ? '1-9' : n < 100 ? '10-99' : n < 1000 ? '100-999' : '1000+');

export function Button({ label, variant = 'secondary', size = 'md', isIconOnly, loading, disabled, onPress }: ButtonProps & { children?: React.ReactNode }) {
  // 契约要求 disabled 仍可被读屏发现（aria-disabled，不移出 tab 序），antd 用原生 disabled 会把按钮彻底移出可聚焦性。
  // 这是唯一一处「我们不接受 antd 默认行为」的地方，代价是 3 行。
  const blocked = !!disabled;
  const emit = useEmit('Button');
  const press = (e: React.MouseEvent<HTMLElement>) => {
    // 被挡下的点击也要发：它正是「用户想点但点不了」这个摩擦信号，不发就只剩「没人点」的假象
    emit('press', { outcome: blocked ? 'blocked' : 'ok', variant, size });
    if (blocked) { e.preventDefault(); e.stopPropagation(); return; }
    onPress?.(e as never);
  };
  return (
    <AntButton
      // 关掉 antd 的「两个汉字之间自动插一个空格」：契约里的 label 是调用方给的原文，
      // 渲染层不替作者改文案。不关的话「连上」会渲染成「连 上」，读屏与 E2E 名字都对不上。
      autoInsertSpace={false}
      type={BTN_TYPE[variant]}
      danger={variant === 'danger'}
      size={SIZE[size]}
      loading={loading}
      aria-disabled={blocked || undefined}
      aria-label={isIconOnly ? label : undefined}
      className={blocked ? 'ds-btn--blocked' : undefined}
      onClick={press}
    >
      {isIconOnly ? undefined : label}
    </AntButton>
  );
}

export function Input({ label, value, defaultValue, onChange, placeholder, status = 'default', size = 'md', disabled, readOnly }: InputProps) {
  const id = React.useId();
  const emit = useEmit('Input');
  const state = status === 'error' ? 'invalid' : 'dirty';
  const input = (
    <AntInput
      id={id}
      value={value}
      defaultValue={defaultValue}
      onChange={(e) => { emit('change', { fieldState: 'dirty', size, status }); onChange?.(e.target.value as any); }}
      onBlur={() => emit('blur', { fieldState: state, status })}
      placeholder={placeholder}
      status={STATUS[status]}
      size={SIZE[size]}
      disabled={disabled}
      readOnly={readOnly}
    />
  );
  if (!label) return input;
  return (
    <div className="ds-field">
      <label className="ds-field__label" htmlFor={id}>{label}</label>
      {input}
    </div>
  );
}

export function Select({ label, value, placeholder, options, onChange, size = 'md', status = 'default' }: SelectProps) {
  const id = React.useId();
  const emit = useEmit('Select');
  return (
    <div className="ds-field">
      <label className="ds-field__label" htmlFor={id}>{label}</label>
      <AntSelect
        id={id}
        value={value}
        placeholder={placeholder}
        options={options}
        onChange={(v) => { emit('pick', { outcome: typeof v === 'undefined' ? 'cleared' : 'ok', size }); onChange?.(v as never); }}
        size={SIZE[size]}
        status={STATUS[status]}
        style={{ width: '100%' }}
      />
    </div>
  );
}

export function DatePicker({ label, value, onChange, min, max, size = 'md' }: DatePickerProps) {
  const id = React.useId();
  const emit = useEmit('DatePicker');
  return (
    <div className="ds-field">
      <label className="ds-field__label" htmlFor={id}>{label}</label>
      <AntDatePicker
        id={id}
        value={value ? dayjs(value) : null}
        onChange={(d) => { emit('pick', { outcome: d ? 'ok' : 'cleared' }); onChange?.(d ? d.format('YYYY-MM-DD') : ''); }}
        minDate={min ? dayjs(min) : undefined}
        maxDate={max ? dayjs(max) : undefined}
        format="YYYY/MM/DD"
        placeholder="选择日期"
        size={SIZE[size]}
        style={{ width: '100%' }}
      />
    </div>
  );
}

export function Modal({ open, title, children, footer, size = 'md', onClose }: ModalProps) {
  const emit = useEmit('Modal');
  return (
    <AntModal
      open={open}
      title={title}
      footer={footer}
      width={MODAL_WIDTH[size]}
      onCancel={() => { emit('close', { outcome: 'cancel' }); onClose(undefined as never); }}
      afterOpenChange={(o) => { if (o) emit('open', { size }); else emit('close', { outcome: 'closed' }); }}
      destroyOnHidden
      maskClosable
      keyboard
      centered
    >
      {children}
    </AntModal>
  );
}

export function Table({ columns, rows, rowKey, density = 'normal', loading }: TableProps) {
  const emit = useEmit('Table');
  // 空态是设计问题高发处：没有数据时用户看到什么，只有真渲染时才知道
  React.useEffect(() => {
    if (!loading && rows.length === 0) emit('empty_shown', { rowsBucket: bucket(rows.length) });
  }, [rows.length, loading, emit]);
  return (
    <AntTable
      columns={columns as any}
      dataSource={rows}
      rowKey={rowKey}
      size={TABLE_SIZE[density]}
      loading={loading}
      pagination={false}
    />
  );
}

export function Switch({ checked, onChange, size = 'md', disabled, label }: SwitchProps) {
  const id = React.useId();
  const emit = useEmit('Switch');
  return (
    <label className="ds-switch-row" htmlFor={id}>
      <AntSwitch id={id} checked={checked} onChange={(v) => { emit('toggle', { outcome: disabled ? 'blocked' : 'ok' }); onChange?.(v); }} size={size === 'sm' ? 'small' : undefined} disabled={disabled} />
      <span className="ds-switch-row__label">{label}</span>
    </label>
  );
}
