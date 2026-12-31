// 红对照夹具：全是原生控件 + 自研原子件，map 一条都接不住。
// 期望：dsm plan --strict 必须退 3，否则「计划 0 个文件」会被误读成「没有活干」。
import { Button } from '@/components/ui/button';

export function Page() {
  return (
    <div>
      <button onClick={() => {}}>保存</button>
      <input value="" />
      <select><option>a</option></select>
      <Button>x</Button>
    </div>
  );
}
