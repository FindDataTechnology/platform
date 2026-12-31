/**
 * 传感面行为验收夹具。
 *
 * 重点：这里所有交互都由 Playwright 真点/真输入触发，不是直接调 emit —— 否则测的是「函数能跑」，
 * 不是「组件在那个语义点上真的发了」。sink 把事件塞进 window.__dsEvents，脚本读完落 JSONL。
 */
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import {
  DSProvider,
  Button,
  Input,
  Select,
  Switch,
  Checkbox,
  FormField,
  Modal,
  Table,
  Pagination,
  Empty,
  Tag,
  Card,
  Text,
  Stack,
  Spinner,
  Divider,
  DatePicker,
} from '../adapters/react/index';
import type { DsEvent } from '../adapters/react/index';
import './ds-telemetry-spec.css';

declare global {
  interface Window {
    __dsEvents: DsEvent[];
    __dsSpilled: DsEvent[];
    __dsSinkCalls: number;
    __dsMount: (mode: 'on' | 'off') => void;
  }
}

const on: DsEvent[] = [];
window.__dsEvents = on;
window.__dsSpilled = [];
window.__dsSinkCalls = 0;

// 故意用「每次一条」的 sink（batched=false）：验收要的是逐条时序，不是吞吐
const sink = (batch: DsEvent[]) => {
  window.__dsSinkCalls++;
  for (const e of batch) {
    window.__dsSpilled.push(e);
    window.__dsEvents.push(e);
  }
};

function App({ mode }: { mode: 'on' | 'off' }) {
  const [open, setOpen] = React.useState(false);
  const [page, setPage] = React.useState(1);
  const [sw, setSw] = React.useState(false);
  const [cb, setCb] = React.useState(false);
  const [pick, setPick] = React.useState('b');
  const [date, setDate] = React.useState('');
  const [typed, setTyped] = React.useState('');
  const [err, setErr] = React.useState<string | undefined>(undefined);
  return (
    <DSProvider telemetry={mode === 'on' ? { sink, batchSize: 1, flushMs: 0, source: 'test' } : undefined}>
      <div style={{ padding: 24, display: 'grid', gap: 16, maxWidth: 720 }}>
        <Stack direction="row" gap="2">
          {/* 一个正常按钮 + 一个被挡下的按钮：blocked 点击率是摩擦信号 */}
          <Button label="保存" onPress={() => setErr(undefined)} />
          <Button label="提交" disabled onPress={() => undefined} />
          <Button label="打开弹窗" onPress={() => setOpen(true)} />
        </Stack>
        <FormField label="邮箱" error={err} required>
          <Input value={typed} onChange={setTyped} />
        </FormField>
        <Button label="制造错误" onPress={() => setErr('邮箱格式不对')} />
        <Select label="环境" value={pick} onChange={(v) => setPick(String(v))} options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} />
        <DatePicker label="日期" value={date} onChange={setDate} />
        <label style={{ display: 'flex', gap: 8 }}>
          <span>开关</span>
          <Switch label="启用" checked={sw} onChange={setSw} />
        </label>
        <Checkbox label="同意" checked={cb} onChange={setCb} />
        <Pagination page={page} pageCount={3} total={128} onChange={setPage} />
        <Table columns={[{ title: '名称', dataIndex: 'n' }]} rows={[]} rowKey="n" />
        <Empty title="没有数据" action={<Button label="新建" onPress={() => undefined} />} />
        <Card title="卡片"><Text>正文</Text><Divider /><Tag>标签</Tag><Spinner /></Card>
        <Modal open={open} title="弹窗" onClose={() => setOpen(false)}><p>内容</p></Modal>
        {/* 故意越界：variant 不在 Button 契约里。这里必须绕开类型，因为「agent 写错类型」正是要抓的场景 */}
        <div data-testid="violator">
          {React.createElement(Button as never, { label: '越界按钮', variant: 'huge' } as never)}
        </div>
      </div>
    </DSProvider>
  );
}

let root: ReturnType<typeof createRoot> | null = null;
window.__dsMount = (mode) => {
  const el = document.getElementById('root')!;
  if (root) root.unmount();
  on.length = 0;
  window.__dsSpilled = [];
  window.__dsSinkCalls = 0;
  root = createRoot(el);
  root.render(<App mode={mode} />);
};
window.__dsMount('on');
