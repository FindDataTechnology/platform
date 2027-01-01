/**
 * 这一层是「我们真的自己拥有」的部分。
 *
 * 判据：antd 有没有这个东西？有 → 适配（commodity.tsx）；没有、或者它的语义不够具体 → 自己写。
 * Empty 不是「空状态图标组件」，它规定的是「没有数据时用户该看到什么、能做什么」；
 * Tag 的 tone 是契约里的五个词，不是 antd 的 color 预设。这类东西没人能替我们做。
 */
import * as React from 'react';
import { useEmit } from './telemetry';
import type { CardProps, CheckboxProps, DividerProps, EmptyProps, FormFieldProps, PaginationProps, SpinnerProps, StackProps, TagProps, TextProps } from '../../generated/react-props';

export function Tag({ tone = 'neutral', size = 'md', children }: TagProps) {
  // 类名与 data-* 直接对齐 styles/ds.css 的既有选择器 —— 换实现不换皮肤
  return (
    <span className="ds-tag" data-tone={tone} data-size={size}>
      {children}
    </span>
  );
}

export function Empty({ title, description, action, size = 'md' }: EmptyProps) {
  const emit = useEmit('Empty');
  return (
    <div className="ds-empty" data-size={size} role="status">
      <p className="ds-empty__title">{title}</p>
      {description ? <p className="ds-empty__desc">{description}</p> : null}
      {action ? (
        <div
          className="ds-empty__action"
          onClickCapture={() => emit('action_press', { outcome: 'ok' })}
        >
          {action}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Card / Text / Stack / Divider 是「布局与文字」这一类，antd 里各有一个长得差不多的东西，
 * 但它们的语义边界（Card 不做弹层、Stack 只有两档方向、Text 的 tone 只有四个词）是我们的，
 * 所以留在这一层自己写；样式全部来自 styles/ds.css 的既有选择器。
 */
export function Card({ size = 'md', elevation = 'flat', title, children }: CardProps) {
  const id = React.useId();
  return (
    <div className="ds-card" data-size={size} data-elevation={elevation} aria-labelledby={title ? id : undefined}>
      {title ? (
        <div className="ds-card__head">
          <h3 className="ds-card__title" id={id}>
            {title}
          </h3>
        </div>
      ) : null}
      {children}
    </div>
  );
}

export function Text({ as: Tag = 'p', size = 'md', tone = 'primary', weight = 'regular', truncate, children }: TextProps) {
  return (
    <Tag className="ds-text" data-size={size} data-tone={tone} data-weight={weight} data-truncate={truncate ? 'true' : undefined}>
      {children}
    </Tag>
  );
}

export function Stack({ direction = 'column', gap = '3', children }: StackProps) {
  return (
    <div className="ds-stack" data-direction={direction} data-gap={gap}>
      {children}
    </div>
  );
}

export function Divider({ orientation = 'horizontal', label }: DividerProps) {
  return orientation === 'vertical' ? (
    <span className="ds-divider" data-orientation="vertical" role="separator" aria-orientation="vertical" />
  ) : (
    <div className="ds-divider" data-orientation="horizontal" role="separator">
      {label ? <span className="ds-divider__label">{label}</span> : null}
    </div>
  );
}

/**
 * FormField —— 契约声明了 17 个组件，它是唯一一个连实现都没有的（底座闸门把 base:"self" 整体跳过了，
 * 于是「契约有、代码无」一直没被抓住）。这里补齐：label 用 htmlFor 绑控件 id，error 用 role=alert +
 * aria-describedby，required 走 aria-required —— 三条都在契约的 a11y 段里写着，不是这里现编的。
 */
export function FormField({ label, description, error, required = false, children }: FormFieldProps) {
  const id = React.useId();
  const emit = useEmit('FormField');
  // 错误提示是真的渲染出来了才发：只声明 error 但没显示，是另一回事
  React.useEffect(() => {
    if (error) emit('error_shown', { status: 'error' });
  }, [error, emit]);
  const descId = description ? `${id}-desc` : undefined;
  const errId = error ? `${id}-err` : undefined;
  const describedBy = [descId, errId].filter(Boolean).join(' ') || undefined;
  const child = React.isValidElement(children)
    ? React.cloneElement(children as React.ReactElement<Record<string, unknown>>, {
        id,
        'aria-describedby': describedBy,
        'aria-required': required || undefined,
        status: error ? 'error' : undefined,
      })
    : children;
  return (
    <div className="ds-field" data-status={error ? 'error' : undefined}>
      <label className="ds-field__label" htmlFor={id}>
        {label}
        {required ? <span className="ds-field__req" aria-hidden="true"> *</span> : null}
      </label>
      {child}
      {description ? <p className="ds-field__desc" id={descId}>{description}</p> : null}
      {error ? <p className="ds-field__error" id={errId} role="alert">{error}</p> : null}
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * Checkbox / Pagination / Spinner
 * 契约里三个组件声明了 base:"self" 却一直没有实现 —— 底座闸门把 self 整体跳过，于是「契约有、代码无」
 * 静默存在。样式早已在 styles/ds.css 里（零依赖版一直在用），这里只是把它们接成 React 组件。
 * ------------------------------------------------------------------------- */

export function Checkbox({ checked, defaultChecked, indeterminate, onChange, size = 'md', label }: CheckboxProps) {
  const ref = React.useRef<HTMLInputElement>(null);
  const emit = useEmit('Checkbox');
  React.useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!indeterminate;
  }, [indeterminate]);
  return (
    <label className="ds-checkbox-wrap">
      <input
        ref={ref}
        type="checkbox"
        className="ds-checkbox"
        data-size={size}
        checked={checked}
        defaultChecked={defaultChecked}
        aria-checked={indeterminate ? 'mixed' : checked}
        onChange={(e) => { emit('toggle', { outcome: 'ok' }); onChange?.(e.target.checked); }}
      />
      <span>{label}</span>
    </label>
  );
}

export function Pagination({ page, pageCount, total, onChange, size = 'md' }: PaginationProps) {
  const pages = Array.from({ length: Math.max(1, pageCount) }, (_, i) => i + 1);
  const emit = useEmit('Pagination');
  const go = (p: number) => {
    if (p >= 1 && p <= pageCount && p !== page) { emit('page_change', { page: p }); onChange(p); }
  };
  return (
    <nav className="ds-pagination" data-size={size} aria-label="分页">
      {total !== undefined ? <span className="ds-pagination__total">共 {total} 条</span> : null}
      <button type="button" className="ds-pagination__item" aria-label="上一页" disabled={page <= 1} onClick={() => go(page - 1)}>‹</button>
      {pages.map((p) => (
        <button
          key={p}
          type="button"
          className="ds-pagination__item"
          aria-current={p === page ? 'page' : undefined}
          aria-label={`第 ${p} 页`}
          onClick={() => go(p)}
        >
          {p}
        </button>
      ))}
      <button type="button" className="ds-pagination__item" aria-label="下一页" disabled={page >= pageCount} onClick={() => go(page + 1)}>›</button>
    </nav>
  );
}

export function Spinner({ size = 'md', label }: SpinnerProps) {
  return (
    <span className="ds-spinner" data-size={size} role="status" aria-live="polite">
      <span className="ds-sr-only">{label ?? '加载中'}</span>
    </span>
  );
}
