import { FormField, Stack, DatePicker, Button } from '@ds/ui';

// 人改的：antd Form / Form.Item 的布局与校验不属于设计系统契约，按业务语义重写成 FormField + ds DatePicker。
export function Reports() {
  return (
    <Stack gap="4">
      <FormField label="统计区间" description="按自然日统计，含首尾两天">
        <DatePicker label="统计区间" onChange={() => {}} />
      </FormField>
      <Button label="生成报表" variant="primary" onPress={() => {}} />
    </Stack>
  );
}
