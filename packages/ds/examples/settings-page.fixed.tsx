// @surface settings
// 绿对照样本：同一页面，符合契约，lint 必须 0 error。
import { useState } from 'react';
import { Card, Stack, Divider, FormField, Input, Switch, Button, Text } from '@ds/ui';

export function SettingsPage() {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [digest, setDigest] = useState(true);
  const [saving] = useState(false);
  const errors: Record<string, string> = {};
  return (
    <Card>
      <Stack gap={4}>
        <Text variant="title">企业设置</Text>

        <FormField label="企业名称" required description="与营业执照保持一致" error={errors.name}>
          <Input value={name} onChange={setName} placeholder="例如：寻数科技" />
        </FormField>

        <FormField label="统一社会信用代码">
          <Input value={code} onChange={setCode} />
        </FormField>

        <Divider />

        <FormField label="开启周报邮件">
          <Switch checked={digest} onChange={setDigest} />
        </FormField>

        <Stack direction="row" gap={2} justify="end">
          <Button variant="secondary" label="取消" />
          <Button variant="primary" label="保存" loading={saving} />
        </Stack>
      </Stack>
    </Card>
  );
}
