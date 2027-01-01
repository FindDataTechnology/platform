// @surface settings
// 测量样本：一份「模型凭 antd 记忆写出来的设置页」，业务意图完全正确，用词全是底座的。
// 它的作用不是展示错误，而是给「到正确要几轮」提供起点：把这份文件跑 ds measure，得到的就是第 0 轮的基线。
import { Button, Input, Select, DatePicker, Modal, Table, Switch, Space, Form } from 'antd';

export function SettingsPage({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <div style={{ padding: '24px', background: '#fff' }}>
      <Form layout="vertical">
        <Form.Item label="名称">
          <Input placeholder="订单流水" />
        </Form.Item>
        <Form.Item label="时区">
          <Select defaultValue="Asia/Shanghai" options={[{ label: 'Asia/Shanghai', value: 'Asia/Shanghai' }]} />
        </Form.Item>
        <Form.Item label="生效日期">
          <DatePicker picker="date" />
        </Form.Item>
        <Form.Item label="同步">
          <Switch defaultChecked />
        </Form.Item>
        <Space>
          <Button type="primary">保存</Button>
          <Button>取消</Button>
          <Button danger>删除</Button>
        </Space>
      </Form>

      <Table dataSource={[]} columns={[{ title: '名称', dataIndex: 'name' }]} />

      <Modal visible={open} onCancel={onClose} title="删除数据源">
        删除后不可恢复。
      </Modal>

      <div role="dialog" aria-modal="true" style={{ position: 'fixed' }}>
        自造的弹层
      </div>
    </div>
  );
}
