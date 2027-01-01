/**
 * 同一个页面，两套实现。
 * demo/           = 零依赖（原生 HTML + Zag + 我们自己的 CSS）
 * demo-react/     = React + antd，只通过 adapters/react 里的窄适配器使用
 *
 * 关键：这个文件 import 的全是 DS 适配器，从头到尾没有一行 import "antd"。
 * 也就是说：底座换成 Radix / 换回 Zag / 换成别的，这一页一个字都不用改。
 */
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { DSProvider } from '../adapters/react/provider';
import { Button, Input, Select, DatePicker, Modal, Table, Switch } from '../adapters/react/commodity';
import { Tag, Empty, Text, Stack, Divider, FormField, Checkbox, Pagination, Spinner } from '../adapters/react/patterns';
import '../adapters/react/overrides.css';
import './page.css';

const TZ = [
  { label: 'Asia/Shanghai (UTC+8)', value: 'Asia/Shanghai' },
  { label: 'Asia/Tokyo (UTC+9)', value: 'Asia/Tokyo' },
  { label: 'Europe/London (UTC+0)', value: 'Europe/London' },
  { label: 'America/New_York (UTC-5)', value: 'America/New_York' },
];

const ROWS = [
  { id: 'ds-01', name: '订单流水', tz: 'Asia/Shanghai', state: 'success', synced: '2026-12-23 09:12' },
  { id: 'ds-02', name: '客服会话', tz: 'Asia/Tokyo', state: 'warning', synced: '2026-12-23 08:40' },
  { id: 'ds-03', name: '风控事件', tz: 'Europe/London', state: 'danger', synced: '—' },
];

function App({ dark, open }: { dark?: boolean; open?: string }) {
  const [name, setName] = React.useState('订单流水');
  const [tz, setTz] = React.useState('Asia/Shanghai');
  const [date, setDate] = React.useState('');
  const [sync, setSync] = React.useState(true);
  const [confirm, setConfirm] = React.useState(open === 'dialog');
  const [agree, setAgree] = React.useState(false);
  const [retry, setRetry] = React.useState(false);
  const [page, setPage] = React.useState(2);

  // 皮肤有两半：antd 那半由 ConfigProvider 换主题，我们 CSS 那半靠 data-theme。
  // 漏掉这一行就会出现「页底还是白的、输入框已经黑了」——第一次截图就是这个样子。
  React.useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  }, [dark]);

  const columns = [
    { key: 'name', title: '名称', dataIndex: 'name' },
    { key: 'tz', title: '时区', dataIndex: 'tz' },
    {
      key: 'state',
      title: '状态',
      dataIndex: 'state',
      render: (v: string) => (
        <Tag tone={v === 'success' ? 'success' : v === 'warning' ? 'warning' : 'danger'}>
          {v === 'success' ? '正常' : v === 'warning' ? '延迟' : '异常'}
        </Tag>
      ),
    },
    { key: 'synced', title: '最近同步', dataIndex: 'synced' },
  ];

  return (
    <DSProvider dark={dark}>
      <div className="page">
        <header className="page__head">
          <h1 className="page__title">数据源</h1>
          <p className="page__sub">同一套契约，两套实现：这一页由 antd 提供渲染与行为，契约与皮肤仍归我们。</p>
        </header>

        <section className="card">
          <h2 className="card__title">基本设置</h2>
          <div className="grid">
            <Input label="名称" value={name} onChange={setName} size="md" />
            <Select label="时区" value={tz} onChange={setTz as any} options={TZ} />
            <DatePicker label="生效日期" value={date} onChange={setDate} min="2026-01-01" />
            <div className="ds-field">
              <Switch checked={sync} onChange={setSync as any} label="同步到协作空间（需管理员二次确认）" />
            </div>
          </div>
          <div className="card__foot">
            <Button label="取消" variant="secondary" />
            <Button label="保存" variant="primary" />
            <Button label="删除" variant="danger" onPress={() => setConfirm(true)} />
            <Button label="禁用态" variant="secondary" disabled />
          </div>
        </section>

        <section className="card">
          <div className="card__head">
            <h2 className="card__title">已连接</h2>
            <div className="card__actions">
              <Input placeholder="搜索名称或 ID" size="md" />
              <Button label="新建" variant="primary" />
            </div>
          </div>
          <Table columns={columns} rows={ROWS} rowKey="id" density="normal" />
        </section>

        <section className="card">
          <Empty title="还没有接入任何数据源" description="接入后可按小时增量同步；首次全量同步耗时约 3 分钟。" action={<Button label="接入数据源" variant="primary" />} />
        </section>

        <section className="card">
          <h2 className="card__title">组件总览</h2>
          <Stack gap="4">
            <FormField label="企业名称" required description="与营业执照一致，用于开票">
              <Input placeholder="深圳寻数科技有限公司" size="md" />
            </FormField>
            <FormField label="统一社会信用代码" error="长度不足 18 位">
              <Input defaultValue="91440300MA5F" size="md" status="error" />
            </FormField>
            <Divider />
            <Stack direction="row" gap="4">
              <Checkbox label="按小时增量同步" checked={agree} onChange={setAgree} size="md" />
              <Checkbox label="部分分区（indeterminate）" indeterminate size="md" />
              <Checkbox label="含历史归档" size="md" />
            </Stack>
            <Divider />
            <Stack direction="row" gap="4">
              <Spinner size="sm" label="加载中" />
              <Spinner size="md" />
              <Button label="重跑同步" variant="secondary" onPress={() => setRetry(!retry)} />
              <Text tone="secondary" size="sm">{retry ? '已排队，预计 40 秒' : '上次同步 09:12'}</Text>
            </Stack>
            <Divider />
            <Pagination page={page} pageCount={6} total={128} onChange={setPage} size="md" />
          </Stack>
        </section>

        <Modal
          open={confirm}
          title="删除数据源"
          size="sm"
          onClose={() => setConfirm(false)}
          footer={
            <div className="card__foot">
              <Button label="取消" variant="secondary" onPress={() => setConfirm(false)} />
              <Button label="删除" variant="danger" />
            </div>
          }
        >
          删除后不可恢复，历史同步记录会一并清除。
        </Modal>
      </div>
    </DSProvider>
  );
}

const q = new URLSearchParams(location.search);
createRoot(document.getElementById('root')!).render(
  <App dark={q.get('theme') === 'dark'} open={q.get('open') || undefined} />,
);
