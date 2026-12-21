# A5 虚拟密钥目录占位

学生 A5 付费试点未激活时，study-backend 的 `/run/student-a5-keys` 挂载这个空目录：
`bind.create_host_path=false` 要求 source 必须存在，不能指向不存在的路径。

**为什么不启用不是靠这个目录为空**：compose 的总开关门控（`YX_A5_PILOT_ON`）在
开关为空时把 `YX_STUDENT_A5_VIRTUAL_KEY_FILE` 注入为空串，后端根本不会去读这个
挂载——bind 绑哪里都无影响，路由与任务也不会注册。本目录只是让 bind 在语法上
成立的占位。**绝不放入任何真实密钥文件**（激活试点时用 `YX_A5_HOST_VIRTUAL_KEY_DIR`
指向宿主侧专用 0700 目录，密钥轮换在那里进行，与本仓库无关；目录未配时
`YX_A5_KEYDIR_CHECK` 会在 config 期拦截）。
