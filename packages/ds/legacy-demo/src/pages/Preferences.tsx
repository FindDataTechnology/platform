import { Input, Select, Switch } from '@ds/ui';

export function Preferences() {
  return (
    <div>
      <Input label="工作区名称" placeholder="工作区名称" value="寻数" onChange={() => {}} />
      <Switch label="启用偏好同步" checked onChange={() => {}} />
      <Select label="时区" options={[{ value: 'Asia/Shanghai', label: 'Asia/Shanghai' }]} onChange={() => {}} />
    </div>
  );
}
