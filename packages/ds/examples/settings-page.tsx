// @surface settings
// 红对照样本：故意违反 9 条规则，用来证明 lint 判据有区分力。
import { Button, message } from 'antd'; // DS007
import { Input, Card } from '@ds/ui';
import { Table } from '@ds/ui';

const Trash = () => null;

export function SettingsPage() {
  return (
    <div style={{ padding: '13px', background: '#f5f5f5' }}> {/* DS002 / DS001 */}
      <Card>
        <Input placeholder="请输入企业名称" /> {/* DS008 */}
        <Input size="huge" /> {/* DS004 */}
        <Button variant="link" label="查看" /> {/* DS004 */}
        <Button isIconOnly icon={<Trash />} /> {/* DS005 */}
        <button onClick={() => message.success('ok')}>保存</button> {/* DS010 / DS007 */}
        <style>{`.ds-btn { color: red !important; }`}</style> {/* DS003 */}
        <Table dataSource={[]} /> {/* DS006 */}
      </Card>
    </div>
  );
}
