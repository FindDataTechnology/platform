import { Button, Stack } from '@ds/ui';

export function App() {
  return (
    <Stack gap="4">
      <Button label="保存" variant="primary" onPress={() => console.log('save')}/>
      <Button label="取消" variant="ghost" onPress={() => console.log('cancel')}/>
    </Stack>
  );
}
