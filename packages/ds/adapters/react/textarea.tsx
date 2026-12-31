/**
 * Textarea 适配器：antd Input.TextArea 的映射。
 *
 * 为什么不用 `import { Textarea } from 'antd'`：antd 没有顶层 Textarea 导出，
 * 脚手架那么写是因为它只能猜。实现细节在这里归位。
 *
 * 三处刻意的选择：
 *   ① maxLength 一定带 showCount —— 契约反模式 TE-03 就是"限制却不显示计数"，
 *      所以不是"调用方想显示才显示"，而是传了上限就必须让作者看见用了多少。
 *   ② 不传 autoSize —— 自动长高会让提交流程跟着内容长度跳动，按钮位置不稳定。
 *   ③ disabled 与 readOnly 分开透传 —— 审阅场景要可聚焦、可复制（TE-04）。
 */
import * as React from 'react';
import { Input } from 'antd';
import { useEmit } from './telemetry';
import type { TextareaProps } from '../../generated/react-props';

const SIZE = { sm: 'small', md: 'middle', lg: 'large' } as const;
const STATUS = { default: undefined, error: 'error' } as const;

export function Textarea({
  label,
  value,
  defaultValue,
  onChange,
  placeholder,
  rows = 6,
  maxLength,
  status = 'default',
  size = 'md',
  disabled,
  readOnly,
}: TextareaProps) {
  const id = React.useId();
  const emit = useEmit('Textarea');
  const area = (
    <Input.TextArea
      id={id}
      value={value}
      defaultValue={defaultValue}
      onChange={(e) => {
        emit('change', { size, status });
        onChange?.(e.target.value as never);
      }}
      onBlur={() => emit('blur', { status })}
      placeholder={placeholder}
      rows={rows}
      maxLength={maxLength}
      showCount={maxLength ? true : undefined}
      status={STATUS[status]}
      size={SIZE[size]}
      disabled={disabled}
      readOnly={readOnly}
    />
  );
  if (!label) return area;
  return (
    <div className="ds-field">
      <label className="ds-field__label" htmlFor={id}>
        {label}
      </label>
      {area}
    </div>
  );
}
