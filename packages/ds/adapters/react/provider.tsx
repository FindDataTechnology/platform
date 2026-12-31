/**
 * 皮肤从哪来：generated/antd-theme.json / -dark.json —— 都由 contract/tokens.json（+ theme-dark.json）算出来。
 * 所以 antd 的主色、圆角、控件高度、弹层层级，全部是契约的投影，不是手调 CSS。
 *
 * cssVar 前缀 ds-ant：antd 会把这些值发成 --ds-ant-color-primary 这类 CSS 变量。
 * 注意：变量名与我们的 --ds-color-* 不同命名空间，但**值同源**（都来自 tokens.json，且主题是重生成的产物），
 * 所以「视觉一致」靠的是同源生成 + 闸门比对，而不是靠共用变量名。
 *
 * telemetry：provider 同时是传感面的注入点。不传 telemetry 就没有任何流量（默认关闭）；
 * 传 { sink } 之后组件按 contract/components/*.json 里声明的事件往上发结构数据（不含内容）。
 */
import * as React from 'react';
import { ConfigProvider, App as AntApp, theme as antdTheme } from 'antd';
import type { ThemeConfig } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import 'dayjs/locale/zh-cn';
import lightTheme from '../../generated/antd-theme.json';
import darkTheme from '../../generated/antd-theme-dark.json';
import { TelemetryProvider, createTelemetry } from './telemetry';
import type { TelemetryConfig } from './telemetry';

type Skin = { cssVar?: unknown; token?: object; components?: object };

export function DSProvider({
  dark,
  telemetry,
  children,
}: {
  dark?: boolean;
  telemetry?: TelemetryConfig;
  children: React.ReactNode;
}) {
  const skin = React.useMemo<ThemeConfig>(() => {
    const t = (dark ? darkTheme : lightTheme) as Skin;
    return {
      cssVar: t.cssVar as ThemeConfig['cssVar'],
      token: t.token as ThemeConfig['token'],
      components: t.components as ThemeConfig['components'],
      algorithm: dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    };
  }, [dark]);
  // sink 存在才启用：静态渲染、闸门、demo 默认零流量。
  // 这里故意**不**按 telemetry 对象引用重建：调用方几乎都会写成内联字面量（每次渲染都是新对象），
  // 一重建就会换 session id，报表里的会话被切碎、留存与漏斗全错。实例只建一次，配置走热更新。
  const ref = React.useRef<ReturnType<typeof createTelemetry> | null>(null);
  if (!ref.current) ref.current = createTelemetry({ ...telemetry, enabled: Boolean(telemetry?.sink) });
  const tel = ref.current;
  React.useEffect(() => {
    tel.config.sink = telemetry?.sink ?? null;
    tel.config.enabled = Boolean(telemetry?.sink);
    tel.config.app = telemetry?.app;
    tel.config.build = telemetry?.build;
    tel.config.source = telemetry?.source ?? 'app';
    if (telemetry?.sample) tel.config.sample = telemetry.sample;
    tel.setScreen(telemetry?.screen);
  }, [tel, telemetry]);
  return (
    <ConfigProvider theme={skin} locale={zhCN}>
      <AntApp>
        <TelemetryProvider telemetry={tel}>{children}</TelemetryProvider>
      </AntApp>
    </ConfigProvider>
  );
}
