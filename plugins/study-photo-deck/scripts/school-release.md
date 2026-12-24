# 研学方案与手册共存版本 0.3.1

2026-12-24 发布前，线上工作台和插件已由另一轮发布升级为手册版 0.3.0。该版本的插件源码尚未在本分支找到。不要上传本分支 npm run build 直接生成的 0.2.5。这里的常规构建只提供校验逻辑。生产包必须使用下列命令，输入为线上已备份的 0.3.0 插件包。脚本核对输入 SHA-256，只在这个版本上增加方案入口的取材和校验，保留手册代码和客户端。手册不套用校方方案的行程页与人数规则。

    npm run typecheck
    npm run build
    node --test tests/*.test.ts
    python3 scripts/package-school.py /path/to/dsh-study-photo-deck-0.3.0.tgz /path/to/dsh-study-photo-deck-0.3.1.tgz

发布时用平台插件读取器检查版本、对比客户端文件、加载成品测试三条方案入口与手册入口。工作台服务基于 yx-photo-deck:handbook-20261224-496197b5，仅更新 server 下的 content-gen.ts、index.html、workspace.ts、ppt-review.ts 及 src 下的 school-copy.ts、ppt-rules.ts。其余手册源码按在役版本留存。手册完整源码收口后，应改为统一源码构建，停止使用这个临时打包步骤。
