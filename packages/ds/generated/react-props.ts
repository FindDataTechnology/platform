/* 由 scripts/gen-antd.mjs 生成，勿手改。
 * 每个组件的 props 都从 contract/components/*.json 生成 —— 实现（antd）的 prop 名在这里根本不存在。
 * 想加 prop：改契约，再 gen。绕不过去。 */
import type * as React from 'react';

/** Button：触发一个动作。它不是导航入口，也不是链接。 */
export interface ButtonProps {
  /** 按钮文案；图标按钮时作为 aria-label（a11y：isIconOnly 时唯一可见的语义来源） */
  label: string;
  /** 视觉语义 */
  variant?: "primary" | "secondary" | "ghost" | "danger";
  // default: "secondary"
  /** 尺寸；不要用 style 改 padding 模拟尺寸 */
  size?: "sm" | "md" | "lg";
  // default: "md"
  /** 仅图标（a11y：此时 label 转为 aria-label） */
  isIconOnly?: boolean;
  // default: false
  /** 加载中；保持原宽度避免布局跳动 */
  loading?: boolean;
  // default: false
  /** 禁用（a11y：用 aria-disabled，不用 disabled，以便可被读屏发现） */
  disabled?: boolean;
  // default: false
  /** 点击回调 */
  onPress?: (arg: any) => void;
}

/** Card：内容分组容器。它不做页面骨架，也不做弹层。 */
export interface CardProps {
  /** 内边距档位 */
  size?: "sm" | "md" | "lg";
  // default: "md"
  /** 扁平（默认，靠边框）或浮起（带阴影） */
  elevation?: "flat" | "raised";
  // default: "flat"
  /** 分组标题；需要人给语义时在内容里用 Text as="h2" 代替（a11y：渲染为 h3 并以 aria-labelledby 关联卡片） */
  title?: string;
  /** 内容 */
  children: React.ReactNode;
}

/** Checkbox：随表单统一提交的勾选项。即时生效的场景用 Switch。 */
export interface CheckboxProps {
  /** 受控状态 */
  checked?: boolean;
  /** 非受控初值 */
  defaultChecked?: boolean;
  /** 半选（全选表头）（a11y：必须同步 aria-checked="mixed"） */
  indeterminate?: boolean;
  // default: false
  /** (checked: boolean) => void */
  onChange?: (arg: any) => void;
  /** 尺寸 */
  size?: "sm" | "md";
  // default: "md"
  /** 勾选项文案（a11y：与输入框关联） */
  label: string;
}

/** DatePicker：选择单个日期。它不做日期范围、时间与时区换算，那些属于下一批。 */
export interface DatePickerProps {
  /** YYYY-MM-DD；受控值 */
  value?: string;
  /** (value: string) => void，返回 YYYY-MM-DD */
  onChange: (arg: any) => void;
  /** 最早可选日期，早于它的格子禁用 */
  min?: string;
  /** 最晚可选日期 */
  max?: string;
  /** 尺寸 */
  size?: "sm" | "md" | "lg";
  // default: "md"
  /** 可访问名称（a11y：转为 aria-label） */
  label: string;
}

/** Divider：视觉分隔线。它不承担语义分组。 */
export interface DividerProps {
  /** 方向；vertical 需要父容器有明确高度 */
  orientation?: "horizontal" | "vertical";
  // default: "horizontal"
  /** 居中文字标签，可选 */
  label?: string;
}

/** Empty：空状态。它必须给出下一步动作，不能只画个图标。 */
export interface EmptyProps {
  /** 一句话说明为什么空 */
  title: string;
  /** 补充说明或引导 */
  description?: string;
  /** 下一步动作（按钮/链接） */
  action?: React.ReactNode;
  /** 尺寸 */
  size?: "sm" | "md";
  // default: "md"
}

/** FormField：表单字段容器：提供 label、说明、错误文案与可访问性关联。任何输入控件都应被它包住。 */
export interface FormFieldProps {
  /** 字段名（a11y：必须与控件 id 关联，不使用占位符代替） */
  label: string;
  /** 辅助说明，常驻显示 */
  description?: string;
  /** 错误文案；有值时自动切换错误态 */
  error?: string;
  /** 必填（a11y：用 aria-required，不能只靠星号） */
  required?: boolean;
  // default: false
  /** 单个输入控件 */
  children: React.ReactNode;
}

/** Input：单行文本输入。它不负责标签、错误文案与校验，那些由 FormField 承担。 */
export interface InputProps {
  /** 可见标签；填了就直接渲染 label（与 Select/Switch 一致），不填则必须包在 FormField 里（a11y：label 与输入框用 htmlFor 绑定，读屏能念出字段名） */
  label?: string;
  /** 受控值；使用时必须配 onChange */
  value?: string;
  /** 非受控初值 */
  defaultValue?: string;
  /** (value: string) => void */
  onChange?: (arg: any) => void;
  /** 示例提示，不能代替 label */
  placeholder?: string;
  /** 错误态仅用于已提交校验失败后 */
  status?: "default" | "error";
  // default: "default"
  /** 尺寸；同一表单内保持一致 */
  size?: "sm" | "md" | "lg";
  // default: "md"
  /** 禁用，不参与提交 */
  disabled?: boolean;
  // default: false
  /** 只读，可聚焦可复制 */
  readOnly?: boolean;
  // default: false
}

/** Modal：阻断式对话框。它必须能被 Esc 关闭，也必须管住焦点。 */
export interface ModalProps {
  /** 受控开关 */
  open: boolean;
  /** 标题，同时作为 aria-labelledby 来源 */
  title: string;
  /** 正文 */
  children: React.ReactNode;
  /** 操作区；默认右侧对齐 */
  footer?: React.ReactNode;
  /** 关闭回调；Esc、遮罩、关闭按钮都走这里 */
  onClose: (arg: any) => void;
  /** 宽度档位 */
  size?: "sm" | "md" | "lg";
  // default: "md"
}

/** Pagination：数据集分页控件。它不改数据，只发信号。 */
export interface PaginationProps {
  /** 当前页，从 1 开始 */
  page: number;
  /** 总页数 */
  pageCount: number;
  /** 总条数，用于显示 */
  total?: number;
  /** (page: number) => void */
  onChange: (arg: any) => void;
  /** 尺寸 */
  size?: "sm" | "md";
  // default: "md"
}

/** Select：从固定选项里选一个。它不做搜索分页与远程加载，那属于下一批。 */
export interface SelectProps {
  /** 受控值 */
  value?: string;
  /** 未选中时的占位，不能代替 label */
  placeholder?: string;
  // default: "请选择"
  /** { value, label, disabled } */
  options: Array<{ label: string; value: string; disabled?: boolean }>;
  /** (value: string) => void */
  onChange: (arg: any) => void;
  /** 尺寸 */
  size?: "sm" | "md" | "lg";
  // default: "md"
  /** 错误态 */
  status?: "default" | "error";
  // default: "default"
  /** 可访问名称（a11y：转为 aria-label；有 FormField 时由 FormField 提供） */
  label: string;
}

/** Spinner：加载指示。它不阻塞交互，也不代表成功。 */
export interface SpinnerProps {
  /** 尺寸 */
  size?: "sm" | "md" | "lg";
  // default: "md"
  /** 可访问名称（a11y：读屏播报，视觉上可隐藏） */
  label?: string;
  // default: "加载中"
}

/** Stack：一维排列容器。它只管方向和间距，不管对齐美化。 */
export interface StackProps {
  /** 排列方向 */
  direction?: "column" | "row";
  // default: "column"
  /** 间距档位，映射到 space token；不要用 style 改 margin */
  gap?: "0" | "1" | "2" | "3" | "4" | "6" | "8";
  // default: "3"
  /** 子元素 */
  children: React.ReactNode;
}

/** Switch：即时生效的开关。需要点保存才生效的场景用 Checkbox。 */
export interface SwitchProps {
  /** 受控状态 */
  checked: boolean;
  /** (checked: boolean) => void */
  onChange: (arg: any) => void;
  /** 尺寸 */
  size?: "sm" | "md";
  // default: "md"
  /** 禁用 */
  disabled?: boolean;
  // default: false
  /** 可访问名称；视觉上由 FormField 提供（a11y：转为 aria-label，不能为空） */
  label: string;
}

/** Table：数据集展示。它不负责筛选、分页与排序逻辑，只负责呈现。 */
export interface TableProps {
  /** 列定义：key / title / width / align */
  columns: Array<{ key?: string; title: React.ReactNode; dataIndex?: string; width?: number; align?: 'left' | 'center' | 'right'; render?: (value: any, row: any) => React.ReactNode }>;
  /** 数据行；空数组时必须渲染 Empty */
  rows: Array<Record<string, any>>;
  /** 行唯一键，不要用数组下标 */
  rowKey: string;
  /** 紧凑用于 10 行以上的运维类列表 */
  density?: "compact" | "normal";
  // default: "normal"
  /** 加载中；必须保留表头高度避免跳动 */
  loading?: boolean;
  // default: false
}

/** Tag：状态与分类标记。它不是按钮，也不承载长文本。 */
export interface TagProps {
  /** 语义色；颜色必须与含义绑定，不能只按好看选 */
  tone?: "neutral" | "brand" | "success" | "warning" | "danger";
  // default: "neutral"
  /** 尺寸 */
  size?: "sm" | "md";
  // default: "sm"
  /** 短文本，建议 ≤ 6 字 */
  children: string;
}

/** Text：文本排版。它不负责布局间距，也不承载业务链接。 */
export interface TextProps {
  /** 语义标签；标题必须用 h1-h3，不要用 p 加样式模拟 */
  as?: "p" | "span" | "h1" | "h2" | "h3" | "label";
  // default: "p"
  /** 字号档位 */
  size?: "sm" | "md" | "lg" | "xl";
  // default: "md"
  /** 文字颜色语义 */
  tone?: "primary" | "secondary" | "inverse" | "danger";
  // default: "primary"
  /** 字重 */
  weight?: "regular" | "medium" | "bold";
  /** 单行省略；多行省略用 CSS 行数限制，不要截字符串 */
  truncate?: boolean;
  // default: false
  /** 文本内容；只放文本与数字插值，不要塞组件（要组合请用 Stack/Card） */
  children?: React.ReactNode;
}

/** Textarea：多行纯文本输入。它不做富文本、不做 Markdown 预览、不做校验——只负责把一个可能很长的字符串收进来，并且让用户能看见自己写了多少。 */
export interface TextareaProps {
  /** 可见标签；填了就直接渲染 label，不填则必须包在 FormField 里（a11y：label 与文本域用 htmlFor 绑定，读屏能念出字段名） */
  label?: string;
  /** 受控值；使用时必须配 onChange */
  value?: string;
  /** 非受控初值 */
  defaultValue?: string;
  /** (value: string) => void */
  onChange?: (arg: any) => void;
  /** 示例提示，不能代替 label */
  placeholder?: string;
  /** 可见行数；短评 3，正文 6–12。不要靠它撑满屏幕，那会让长文变成短视口里的滚动陷阱 */
  rows?: number;
  // default: 6
  /** 字符上限；填了就显示计数（用户必须能看见还剩多少） */
  maxLength?: number;
  /** 错误态仅用于已提交校验失败后 */
  status?: "default" | "error";
  // default: "default"
  /** 尺寸；同一表单内保持一致 */
  size?: "sm" | "md" | "lg";
  // default: "md"
  /** 禁用，不参与提交 */
  disabled?: boolean;
  // default: false
  /** 只读，可聚焦可复制（正文审阅用它，不要用 disabled） */
  readOnly?: boolean;
  // default: false
}

export type ComponentName =
  | "Button"
  | "Card"
  | "Checkbox"
  | "DatePicker"
  | "Divider"
  | "Empty"
  | "FormField"
  | "Input"
  | "Modal"
  | "Pagination"
  | "Select"
  | "Spinner"
  | "Stack"
  | "Switch"
  | "Table"
  | "Tag"
  | "Text"
  | "Textarea";
