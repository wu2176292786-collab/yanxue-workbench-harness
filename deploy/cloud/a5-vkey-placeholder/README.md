# A5 虚拟密钥目录占位

学生 A5 付费试点**关闭**时，study-backend 的 `/run/student-a5-keys` 挂载的就是
这个空目录——这不是「碰巧没配值」，而是强制语义：compose 的 bind 源是发布清单
派生变量 `YX_A5_KEYDIR_BIND_SOURCE`，`write-release-manifest.sh` 在总开关为空时
把它派生为 `./a5-vkey-placeholder`（本目录），激活时才派生为
`YX_A5_HOST_VIRTUAL_KEY_DIR` 指向的真实宿主目录（该校验存在性/绝对路径/是目录）。

为什么必须派生而不是直读（第三轮评审 P1-1）：若 bind 直读
`YX_A5_HOST_VIRTUAL_KEY_DIR`，只要 `.env` 里按激活步骤写过真实目录，关闭态下
真实密钥目录照样被挂进常驻后端——「关闭」状态下挂载面泄露，目录不存在时
默认链连启动都会失败。compose 插值没有跨变量的字符串 if/else 形态，
派生是唯一诚实的实现。

**绝不放入任何真实密钥文件**。激活试点时密钥轮换在
`YX_A5_HOST_VIRTUAL_KEY_DIR` 指向的宿主侧专用 0700 目录进行，与本仓库无关。
