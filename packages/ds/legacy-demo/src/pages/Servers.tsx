import { Button, Card, Divider, Stack, Table, Tag, Text } from '@ds/ui';

const columns = [
  { key: 'name', title: '名称', dataIndex: 'name' },
  { key: 'tz', title: '时区', dataIndex: 'tz' },
  { key: 'synced', title: '最近同步', dataIndex: 'synced' },
];

const rows = [
  { id: 's-1', name: '订单流水', tz: 'Asia/Shanghai', synced: '2026-12-23 09:12' },
  { id: 's-2', name: '客服会话', tz: 'Asia/Tokyo', synced: '2026-12-23 08:40' },
  { id: 's-3', name: '风控事件', tz: 'Europe/London', synced: '—' },
];

export function Servers() {
  return (
    <Stack direction="column" gap="4">
      <Card title="数据源">
        <Text tone="secondary">共 {rows.length} 个</Text>
        <Table rows={rows} columns={columns} rowKey="id" loading={false} />
      </Card>
      <Divider />
      <Stack gap="2">
        <Button label="新建" variant="primary" onPress={() => console.log('new')}/>
        <Button label="删除" variant="danger" onPress={() => console.log('del')}/>
        <Tag tone="success">正常</Tag>
        <Tag tone="warning">延迟</Tag>
        <Tag tone="danger">异常</Tag>
      </Stack>
    </Stack>
  );
}
