/**
 * 一致性夹具（antd 版）。与 demo/conformance.html 语义必须一致：
 * 同一个 h1、同一组可访问名（时区 / 生效日期 / 删除数据源）、同样 4 个选项、3 行数据、4 个表头。
 */
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { DSProvider } from '../adapters/react/provider';
import { Button, Select, DatePicker, Modal, Table } from '../adapters/react/commodity';
import { Tag } from '../adapters/react/patterns';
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

function App() {
  const [tz, setTz] = React.useState('Asia/Shanghai');
  const [date, setDate] = React.useState('');
  const q = new URLSearchParams(location.search);
  const dark = q.get('theme') === 'dark';
  const [open, setOpen] = React.useState(q.get('open') === 'dialog');

  // 皮肤两半都要切：antd 那半靠 ConfigProvider，我们 CSS 那半靠 data-theme。
  // 少了这一行，暗色截图会拍出「antd 黑了、页面还是白的」——上一版正是这个错。
  React.useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  }, [dark]);

  const columns = [
    { key: 'name', title: '名称', dataIndex: 'name' },
    { key: 'tz', title: '时区', dataIndex: 'tz' },
    { key: 'state', title: '状态', dataIndex: 'state', render: (v: string) => <Tag tone={v === 'success' ? 'success' : v === 'warning' ? 'warning' : 'danger'}>{v === 'success' ? '正常' : v === 'warning' ? '延迟' : '异常'}</Tag> },
    { key: 'synced', title: '最近同步', dataIndex: 'synced' },
  ];

  return (
    <DSProvider dark={dark}>
      <div className="page">
        <h1>数据源</h1>
        <section className="card">
          <h2 className="card__title">基本设置</h2>
          <Select label="时区" value={tz} onChange={setTz as any} options={TZ} />
          <div style={{ height: 16 }} />
          <DatePicker label="生效日期" value={date} onChange={setDate} />
        </section>
        <section className="card">
          <h2 className="card__title">已连接</h2>
          <Table columns={columns} rows={ROWS} rowKey="id" density="normal" />
        </section>
        <section className="card">
          <h2 className="card__title">危险操作</h2>
          <Button label="删除数据源" variant="danger" onPress={() => setOpen(true)} />
        </section>
        <Modal open={open} title="删除数据源" size="sm" onClose={() => setOpen(false)}
          footer={<div style={{ display: 'flex', gap: 8 }}><Button label="取消" variant="secondary" onPress={() => setOpen(false)} /><Button label="删除" variant="danger" /></div>}>
          删除后不可恢复，历史同步记录会一并清除。
        </Modal>
      </div>
    </DSProvider>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
