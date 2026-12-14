# init-sql（占位）

compose 把本目录挂到 `/docker-entrypoint-initdb.d:ro`，仅在**空数据卷首次启动**时执行。

本仓库不内置业务建库脚本：`fd_open_data` / `lawbench` / `fleet` / `registry` 的表结构由
数据包（`data/reference`、`data/corpus` 等）随包的迁移脚本提供，属 task 3.1 的数据包实物
与 task 3.2 的升级演练范围。构建器会原样把本目录拷进 bundle，保证 compose 的绑定挂载
不会指向不存在的路径；数据包就位后在此放入 `001-init.sql` 等幂等脚本即可。
