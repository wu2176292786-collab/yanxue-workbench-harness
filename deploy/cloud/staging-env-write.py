#!/usr/bin/env python3
"""预发 .env.staging 的权威生成器（PR #33 二审返修 P1-2 范式改写）。

范式：从「缺失才写」到「分类强制」。.env.staging 每次 init/up 全量重写，
除白名单旋钮外不保留任何既有值——复制生产 .env、手改、export/空格等
dotenv 异形、上次残留，全部在这一步被纠正或拒绝：

  结构（structure）   强制预发偏移值（宿主路径/网络/端口/owner/规模）
  密钥（pin）          独立随机生成一次，固定在 .env.staging.secrets（0600），
                      跨 up 稳定（PG 卷/会话不因此失效），但与生产必然不同
  付费/上游（mock）    强制 mock 值或清空——预发没有真实付费输入路径
  A5 试点（a5）        全部强制清空 + COMPOSE_PROFILES 强制空（预发不承载）
  构建/发布（build）   强制清空（镜像标签只来自 release-manifest/白名单 shell）
  旋钮（knob）         纯非安全旋钮，唯一允许保留用户值的类别
  未知键               丢弃并警告（可能是 compose 未来新增变量——静默保留
                      等于让未分类变量逃逸归类）

解析（宽容识别、规范重写）：
  合法 dotenv 异形全部识别：export 前缀、等号两侧空格、单/双引号值、
  引号闭合后的行尾注释、双引号内转义（按 Docker Compose 实证语义）。
  重复键按文件性质分层：.env.staging 是生成物——末行生效+警告并纠正重写；
  .env.staging.secrets 是受控输入——重复即拒绝。语法畸形行拒绝启动（非零
  退出），旧版改写器的双层引号坏值逐层剥壳自愈修复。

用法：
  python3 staging-env-write.py --env-file .env.staging \
      --secrets-file .env.staging.secrets --host-root /var/lib/yx-staging
  python3 staging-env-write.py --print-table          # 穷举归类表（评审核对用）
  python3 staging-env-write.py --list-compose-vars     # compose 全部插值变量名
"""

import argparse
import os
import re
import secrets
import stat
import sys

# ── 归类表（110 键 = base docker-compose.yml 108 个插值变量〔已含 COMPOSE_PROFILES、LITELLM_MASTER_KEY、ink59 与 radar〕+ handbook overlay 独有 2 个〔YX_HANDBOOK_ADMIN_TOKEN、YX_TAG〕）──
# 评审核对口径：每个变量恰好一类；新增 compose 变量不在表内时 --check 报错。
# 类别语义见文件头。structure 的取值在 STRUCTURE_VALUES；pin 在 PIN_KEYS；
# mock 的取值在 MOCK_VALUES；a5/build/prod-pin 全部 force-empty。
TABLE = {
    # compose 激活机制（非服务配置，但经 env-file 生效，必须管住）
    "COMPOSE_PROFILES": ("a5", "激活闸：a5-pilot 唯一激活凭据，预发强制空"),

    # ── 密钥（pin：随机生成一次并固定）──
    "LITELLM_MASTER_KEY": ("pin", "litellm 管理面主密钥"),
    "YX_SPAWNER_PG_PASSWORD": ("pin", "spawner 数据库密码（卷内固化，轮换即破坏存量卷）"),
    "YX_LITELLM_PG_PASSWORD": ("pin", "litellm 数据库密码（同上）"),
    "YX_REDIS_PASSWORD": ("pin", "redis 密码"),
    "YX_SESSION_SECRET": ("pin", "会话签名密钥——共享即可伪造生产信任凭据"),
    "YX_TENANT_TOKEN_SECRET": ("pin", "租户 JWT 签名密钥"),
    "YX_BROWSER_PROOF_KEY": ("pin", "浏览器操作证明密钥"),
    "YX_PLATFORM_CONFIG_TOKEN": ("pin", "平台配置令牌"),
    "YX_RADAR_INTERNAL_TOKEN": ("pin", "Spawner↔radar 内部调用令牌"),
    "YX_BROWSER_TOKEN": ("pin", "browser 服务令牌"),
    "YX_BROWSER_PROXY_TOKEN": ("pin", "web-proxy→browser 令牌"),
    "YX_DECK_INTERNAL_SECRET": ("pin", "photo-deck 内部密钥"),
    "YX_BUDGET_TOKEN": ("pin", "预算内部接口令牌"),
    "YX_LEARNING_ADMIN_KEY": ("pin", "学习引擎平台管理密钥（签名类，预发独立随机，不复制生产）"),

    # ── 付费/上游（强制 mock 或空）──
    "YX_STUDIO_LLM_KEY": ("mock", "studio 付费 LLM 密钥→mock-upstream-key"),
    "YX_DECK_LLM_KEY": ("mock", "photo-deck 付费 LLM 密钥→mock-upstream-key"),
    "YX_DECK_LLM_BASE": ("mock", "photo-deck LLM 端点→mock-upstream"),
    "YX_PHOTO_DECK_API_KEY": ("mock", "photo-deck 生图 key→mock-upstream-key"),
    "YX_PHOTO_DECK_API_BASE": ("mock", "photo-deck 生图端点（默认就是真实付费 tokenfree）→mock-upstream"),
    "YX_SEARCH_UPSTREAM_BASE": ("mock", "搜索/RAG 上游（默认真实付费 deepseek）→mock-upstream"),
    "YX_RADAR_PROXY": ("mock", "雷达数据源代理→空（provider=none 零费用）"),
    "YX_LEARNING_AUTO_REVIEW": ("mock", "学习引擎后台自动复盘开关→强制 off（预发不许用平台密钥跑付费复盘）"),
    "YX_LEARNING_PRICES_JSON": ("mock", "学习引擎复盘计价表 JSON→空（AUTO_REVIEW 强制 off，不产生复盘费用）"),
    "YX_LEARNING_DAILY_CAP": ("mock", "学习引擎每租户每日复盘上限→空（AUTO_REVIEW 强制 off，compose 缺省值即可）"),

    # ── A5 付费试点（全部强制空）──
    "YX_A5_PILOT_ON": ("a5", "A5 总开关"),
    "YX_STUDENT_A5_PAID_PILOT_ON": ("a5", "A5 付费开关"),
    "YX_A5_BROWSER_PROOF_KEY": ("a5", "A5 证明密钥"),
    "YX_STUDENT_A5_BROWSER_PROOF_KEY": ("a5", "A5 证明密钥（旧键名）"),
    "YX_A5_DISPATCH_SECRET": ("a5", "A5 调度密钥"),
    "YX_A5_PILOT_USER_ID": ("a5", "A5 试点用户"),
    "YX_STUDENT_A5_PILOT_USER_ID": ("a5", "A5 试点用户（旧键名）"),
    "YX_A5_PILOT_TENANT_ID": ("a5", "A5 试点租户"),
    "YX_A5_PILOT_INSTANCE_ID": ("a5", "A5 试点实例"),
    "YX_A5_INSTANCE_IMAGE_ID": ("a5", "A5 实例镜像钉"),
    "YX_A5_HOST_VIRTUAL_KEY_DIR": ("a5", "A5 虚拟密钥目录"),
    "YX_A5_KEYDIR_BIND_SOURCE": ("build", "A5 keydir bind 源（compose 无条件 :? 必填，release-manifest 供给——绝不能写空行，实证见文件头注释）"),
    "YX_A5_RENDERER_IMAGE": ("a5", "A5 renderer 镜像"),
    "YX_A5_GATEWAY_IMAGE": ("a5", "A5 gateway 镜像钉"),
    "YX_A5_SPAWNER_IMAGE": ("a5", "A5 spawner 镜像钉"),
    "YX_A5_STUDY_BACKEND_IMAGE": ("a5", "A5 study-backend 镜像钉"),

    # ── 构建/发布产物（强制空：只许 release-manifest/白名单 shell 供给）──
    "YX_REVISION": ("build", "构建溯源号"),
    "YX_LITELLM_IMAGE": ("build", "发布清单镜像"),
    "YX_SPAWNER_IMAGE": ("build", "发布清单镜像"),
    "YX_RADAR_IMAGE": ("build", "发布清单镜像（独立 radar 进程）"),
    "YX_GATEWAY_FRONT_IMAGE": ("build", "发布清单镜像"),
    "YX_WEB_PROXY_IMAGE": ("build", "发布清单镜像"),
    "YX_BROWSER_IMAGE": ("build", "发布清单镜像"),
    "YX_STUDY_BACKEND_IMAGE": ("build", "发布清单镜像"),
    "YX_STUDY_PRESS_IMAGE": ("build", "发布清单镜像"),
    "YX_PHOTO_DECK_IMAGE": ("build", "发布清单镜像"),
    "YX_DOCKER_PROXY_IMAGE": ("build", "发布清单镜像（工作包 2-2 docker-api-proxy）"),
    "YX_INSTANCE_IMAGE": ("build", "实例镜像标签（staging-up 经 shell 白名单注入）"),

    # ── 生产运营钉（预发无意义且有害，强制空）──
    "YX_INSTANCE_CANARY_IMAGE_ID": ("prod-pin", "生产金丝雀镜像钉"),
    "YX_INSTANCE_CANARY_USER_ID": ("prod-pin", "生产金丝雀用户钉"),

    # ── 结构（强制预发偏移）──
    "YX_NET_PREFIX": ("structure", "网络名前缀"),
    "YX_TENANT_IPBASE": ("structure", "tenant-net 子网前三段"),
    "YX_CADDY_PORTMAP": ("structure", "caddy 主端口映射"),
    "YX_CADDY_RELAY_PORTMAP": ("structure", "caddy relay 端口映射"),
    "YX_LITELLM_ADMIN_PORT": ("structure", "litellm 管理面端口"),
    "YX_INSTANCE_PUBLIC_PORT": ("structure", "实例公开端口"),
    "YX_LITELLM_CONTAINER_NAME": ("structure", "spawner 定价双写的容器名"),
    "YX_HOST_ETC": ("structure", "宿主配置树 etc"),
    "YX_HOST_GATEWAY_DIR": ("structure", "宿主网关副本目录"),
    "YX_HOST_INSPIRATION": ("structure", "宿主灵感镜像目录"),
    "YX_INSTANCE_OWNER": ("structure", "实例归属标签（P0）"),
    "YX_PREWARM_SIZE": ("structure", "预热池规模（预发=0 省内存）"),
    "YX_MAX_INSTANCES": ("structure", "实例上限（预发容量封顶）"),
    "YX_RADAR_DAILY_CALL_LIMIT": ("structure", "雷达日调用上限（预发=0 成本门）"),
    "YX_RADAR_DAILY_COIN_LIMIT": ("structure", "雷达日金币上限（预发=0 成本门）"),
    # 研学后端 PG 切换（2026-12-22 工作包 2-1）：密码是独立 pin——预发必须有
    # 自己的随机值，绝不复制生产（预发 PG 卷与生产无关，但分类一致性能防
    # 「复制生产 .env 过一遍」把生产密码泄进预发树）。开关是旋钮，语义
    # 「非空=开」：0/false/空格（引号形态）都算开，关闭唯一方式是清空——
    # 预发必须能排练 PG 切换（旋钮非空时 COMPOSE_PROFILES 自动带 study-pg，
    # 见 cmd_write 的 a5 段）。
    "YX_STUDY_PG_PASSWORD": ("pin", "study-pg 数据库密码（独立 pin，不复制生产值）"),
    "YX_STUDY_PG_ON": ("knob", "PG 切换开关（非空=开；0/false/引号空格都算开——清空才是关）"),
    "YX_TENANT_TOKEN_ISSUER": ("structure", "JWT issuer（空=compose 默认，双栈一致）"),
    "YX_TENANT_TOKEN_AUDIENCE": ("structure", "JWT audience（空=compose 默认）"),
    "YX_PHOTO_DECK_UPSTREAM": ("structure", "photo-deck 内部上游（空=容器名默认值两栈各自正确）"),
    "YX_DECK_API_BASE": ("structure", "deck 内部端点（空=按 IPBASE 派生，随结构偏移）"),
    "INK59_UPSTREAM": ("structure", "水墨工作台上游（空=compose 默认 ink59:42858）"),
    "YX_INK59_IMAGE": ("structure", "水墨工作台镜像（空=compose 默认 node:24-alpine）"),

    # ── 旋钮（纯非安全，唯一保留用户值的类别）──
    "YX_BUDGET_CREDITS_PER_MTOK": ("knob", "计费折算率"),
    "YX_BUDGET_RESERVE_IMAGE": ("knob", "生图预留额度"),
    "YX_BUDGET_RESERVE_TEXT": ("knob", "文本预留额度"),
    "YX_DECK_LLM_MODEL": ("knob", "deck 模型名"),
    "YX_IMAGE_QUOTA_ENABLED": ("knob", "生图配额开关"),
    "YX_INSTANCE_CPUS": ("knob", "实例 CPU 限额"),
    "YX_INSTANCE_DOMAIN": ("knob", "实例子域后缀（展示形态）"),
    "YX_INSTANCE_ENDPOINT_MODE": ("knob", "实例寻址模式"),
    "YX_INSTANCE_MEMORY_MB": ("knob", "实例内存限额"),
    "YX_INSTANCE_PIDS_LIMIT": ("knob", "实例 pid 限额"),
    "YX_INSTANCE_RUNTIME": ("knob", "实例容器运行时（runsc/runc——只影响预发实例自身）"),
    "YX_INSTANCE_START_TIMEOUT_MS": ("knob", "实例启动超时"),
    "YX_LITELLM_UI_URL": ("knob", "litellm 管理台展示 URL"),
    "YX_PUBLIC_BASE_URL": ("knob", "平台公开 base URL（展示/回调形态）"),
    "YX_RADAR_CONTACT_DAILY_LIMIT": ("knob", "雷达联系人日上限（不产生上游费用）"),
    "YX_RADAR_LOOKBACK_DAYS": ("knob", "雷达回看天数"),
    "YX_RADAR_MAX_PAGES_PER_RUN": ("knob", "雷达单轮页数"),
    "YX_RADAR_PUBLIC_DAILY": ("knob", "公开公告日扫开关"),
    "YX_SESSION_COOKIE_DOMAIN": ("knob", "会话 cookie 域"),
    "YX_STUDIO_BACKGROUND": ("knob", "studio 后台执行开关（LLM key 已 mock，零费用）"),
    "YX_STUDIO_BACKGROUND_CONCURRENCY": ("knob", "后台并发度"),
    "YX_TARGET_PLATFORM": ("knob", "目标平台（验证机架构选择，无安全义）"),
    "YX_PROXY_RUNTIME": ("knob", "docker-api-proxy 强制运行时（runsc/空——只影响实例容器自身）"),
    "YX_PROXY_MEMORY_MIN_MB": ("knob", "代理内存下限（调参窗口，无安全义）"),
    "YX_PROXY_MEMORY_MAX_MB": ("knob", "代理内存上限（调参窗口）"),
    "YX_PROXY_CPUS_MIN_MC": ("knob", "代理 CPU 下限（毫核）"),
    "YX_PROXY_CPUS_MAX_MC": ("knob", "代理 CPU 上限（毫核）"),
    "YX_PROXY_PIDS_MIN": ("knob", "代理 pid 下限"),
    "YX_PROXY_PIDS_MAX": ("knob", "代理 pid 上限"),
    "YX_USD_PER_CNY": ("knob", "汇率折算"),

    # ── handbook overlay（手册渲染；预发不叠 handbook，但归类覆盖以备将来）──
    "YX_HANDBOOK_ADMIN_TOKEN": ("pin", "手册渲染管理令牌（签名类密钥）"),
    "YX_TAG": ("build", "构建批次标签（build-provenance 经 shell 白名单注入）"),
}

def structure_values(host_root):
    return {
        "YX_NET_PREFIX": "yx-staging",
        "YX_TENANT_IPBASE": "172.32.41",
        "YX_CADDY_PORTMAP": "127.0.0.1:19500:9500",
        "YX_CADDY_RELAY_PORTMAP": "127.0.0.1:19443:9500",
        "YX_LITELLM_ADMIN_PORT": "19511",
        "YX_INSTANCE_PUBLIC_PORT": "19500",
        "YX_LITELLM_CONTAINER_NAME": "yx-staging-litellm-1",
        "YX_HOST_ETC": f"{host_root}/etc",
        "YX_HOST_GATEWAY_DIR": f"{host_root}/gateway",
        "YX_HOST_INSPIRATION": f"{host_root}/inspiration-mirror",
        "YX_INSTANCE_OWNER": "yx-staging",
        "YX_PREWARM_SIZE": "0",
        "YX_MAX_INSTANCES": "4",
        "YX_RADAR_DAILY_CALL_LIMIT": "0",
        "YX_RADAR_DAILY_COIN_LIMIT": "0",
        # 空=compose 默认值（两栈各自正确/一致）
        "YX_TENANT_TOKEN_ISSUER": "",
        "YX_TENANT_TOKEN_AUDIENCE": "",
        "YX_PHOTO_DECK_UPSTREAM": "",
        "YX_DECK_API_BASE": "",
        "INK59_UPSTREAM": "",
        "YX_INK59_IMAGE": "",
    }

MOCK_VALUES = {
    "YX_STUDIO_LLM_KEY": "mock-upstream-key",
    "YX_DECK_LLM_KEY": "mock-upstream-key",
    "YX_DECK_LLM_BASE": "http://mock-upstream:18899/v1",
    "YX_PHOTO_DECK_API_KEY": "mock-upstream-key",
    "YX_PHOTO_DECK_API_BASE": "http://mock-upstream:18899/v1",
    "YX_SEARCH_UPSTREAM_BASE": "http://mock-upstream:18899/v1",
    "YX_RADAR_PROXY": "",
    "YX_LEARNING_AUTO_REVIEW": "off",
    "YX_LEARNING_PRICES_JSON": "",
    "YX_LEARNING_DAILY_CAP": "",
}

# ── 宽容 dotenv 解析 ─────────────────────────────────────────────────
# 合法异形全覆盖：export 前缀 / 等号两侧空格 / 单双引号 / 行尾注释。
# 解析语义按 Docker Compose 实证（compose-go dotenv，2026-12-22 实测）：
#   双引号值：\" \\ \n \r \t 转义解码；未知转义（\x 等）保字面含反斜杠。
#   单引号值：无转义，\ 是字面字符。
#   引号闭合后的尾部只许 空白 或 空白+# 注释；其余内容=畸形硬错误。
#   引号内的 # 是字面量不是注释；未闭合引号是硬错误。
#   非引号值：空白+# 起注释；无空格前置的 # 是字面量。
# 重复键与任何无法识别的非空非注释行都是硬错误。
ASSIGN_RE = re.compile(
    r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$"
)

class MalformedValue(ValueError):
    pass

def _decode_dq_escapes(inner):
    """双引号内部转义解码（compose 语义）：\\n \\r \\t \\" \\\\ 解码；
    未知转义保字面（反斜杠+字符）；末尾孤立反斜杠保字面。"""
    out = []
    i = 0
    n = len(inner)
    while i < n:
        ch = inner[i]
        if ch == "\\" and i + 1 < n:
            nxt = inner[i + 1]
            if nxt == "n":
                out.append("\n")
            elif nxt == "r":
                out.append("\r")
            elif nxt == "t":
                out.append("\t")
            elif nxt == '"':
                out.append('"')
            elif nxt == "\\":
                out.append("\\")
            else:
                out.append("\\" + nxt)
            i += 2
        else:
            out.append(ch)
            i += 1
    return "".join(out)

def unquote(raw):
    """解析等号右侧 raw → 值字符串。畸形（未闭合引号/引号闭合后的
    非注释残留）抛 MalformedValue。"""
    if not raw:
        return ""
    if raw[0] in ("'", '"'):
        q = raw[0]
        # 扫引号闭合位（双引号内 \ 转义下一字符；单引号无转义）
        i = 1
        close = -1
        while i < len(raw):
            ch = raw[i]
            if q == '"' and ch == "\\":
                i += 2
                continue
            if ch == q:
                close = i
                break
            i += 1
        if close < 0:
            raise MalformedValue(f"未闭合的{q}引号")
        inner = raw[1:close]
        tail = raw[close + 1:]
        if tail.strip():
            ts = tail.lstrip()
            if not ts.startswith("#"):
                raise MalformedValue(f"引号闭合后的非注释残留：{tail.strip()[:30]!r}")
        if q == '"':
            return _decode_dq_escapes(inner)
        return inner
    # 非引号值：空白+# 起注释（无空格前置的 # 是字面量，实证 val#x → val#x）
    m = re.match(r"^(.*?)\s+#.*$", raw, re.DOTALL)
    if m:
        return m.group(1).strip()
    return raw

def parse_env_text(text, source_name, dup_policy="reject"):
    """宽容解析 → ({key: value}, dup_keys, repaired_keys)。畸形行永远抛
    ValueError；重复键按 dup_policy：reject 抛错（受控文件，重复即损坏）；
    last-wins 记录后后者生效（生成物 .env.staging——重写结果唯一，
    不残留歧义；评审点名的 export/空格异形注入正是以重复行形态出现，
    必须纠正而不是拒绝）。
    自愈（PR #33 三审 P2-1）：旧版改写器的双层引号坏值（如 KEY=""1024" # c"，
    由「引号值+行尾注释」输入触发）严格解析必然是畸形——对生成物逐层
    剥外层引号重解析并标记 repaired；剥壳后仍畸形才拒绝。"""
    out = {}
    dups = []
    repaired = []
    errors = []
    for lineno, line in enumerate(text.splitlines(), 1):
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        m = ASSIGN_RE.match(line)
        if not m:
            errors.append(f"{source_name}:{lineno}: 无法识别的行（非注释非赋值）：{stripped[:60]}")
            continue
        key, raw = m.group(1), m.group(2)
        try:
            value = unquote(raw)
        except MalformedValue as first_err:
            if dup_policy != "last-wins":
                errors.append(f"{source_name}:{lineno}: 值畸形（{first_err}）：{stripped[:60]}")
                continue
            # 自愈：逐层剥外层引号重解析（旧改写器损坏形态）
            cur, fixed, peels = raw, None, 0
            while peels < 3 and len(cur) >= 2 and cur[0] == '"' and cur[-1] == '"':
                cur = cur[1:-1]
                peels += 1
                try:
                    fixed = unquote(cur)
                    break
                except MalformedValue:
                    continue
            if fixed is None:
                errors.append(f"{source_name}:{lineno}: 值畸形（{first_err}）：{stripped[:60]}")
                continue
            value = fixed
            repaired.append(key)
        if key in out:
            if dup_policy == "reject":
                errors.append(f"{source_name}:{lineno}: 重复键 {key}——受控文件不猜测哪一行生效")
                continue
            dups.append(key)
        out[key] = value
    if errors:
        raise ValueError("\n".join(errors))
    return out, dups, repaired

def read_env_file(path, dup_policy="reject"):
    if not os.path.exists(path):
        return {}, [], []
    with open(path, encoding="utf-8") as f:
        return parse_env_text(f.read(), os.path.basename(path), dup_policy)

def gen_hex():
    return secrets.token_hex(32)

def write_key_value(fh, key, value):
    """统一规范形态：安全字符集直写；其余双引号包裹并转义编码
    （\\→\\\\，"→\\"，换行/回车/制表→\\n\\r\\t——与解析侧的 compose
    语义严格互逆，引号值+行尾注释的输入往返后值不变，三审 P2-1）。"""
    if value and re.fullmatch(r"[A-Za-z0-9_./:@%+\-=,]+", value):
        fh.write(f"{key}={value}\n")
        return
    if value == "":
        fh.write(f"{key}=\n")
        return
    esc = (value.replace("\\", "\\\\")
                .replace('"', '\\"')
                .replace("\n", "\\n")
                .replace("\r", "\\r")
                .replace("\t", "\\t"))
    fh.write(f'{key}="{esc}"\n')

def write_secret_file(path, pin_keys, secrets_values):
    """secrets 文件硬化写入（三审 P3-3）：O_NOFOLLOW 拒绝符号链接；
    已存在时必须是 regular file。返回 False=拒绝（错误已打印）。"""
    nofollow = getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | nofollow, 0o600)
    except OSError as e:
        print(f"[staging-env-write] FAIL: {path} 打开被拒（符号链接或权限问题——secrets 是信任根，拒绝写入）：{e}", file=sys.stderr)
        return False
    st = os.fstat(fd)
    if not stat.S_ISREG(st.st_mode):
        os.close(fd)
        print(f"[staging-env-write] FAIL: {path} 不是普通文件——拒绝写入", file=sys.stderr)
        return False
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write("# 预发 pin 密钥（staging-env-write.py 生成一次后固定；删除即全部重新生成）\n")
        f.write("# 信任边界：本文件是唯一持久权威输入——只能从「旧预发生成物」复制，\n")
        f.write("# 绝不能从生产 .env 复制（那样预发与生产共享签名密钥，隔离失效）。\n")
        for key in pin_keys:
            write_key_value(f, key, secrets_values[key])
    os.chmod(path, 0o600)
    return True

# ── 旧版改写器损坏形态识别（PR #33 四审 P2-1 残留）──────────────────
# 损坏链：用户输入 '2.0' # comment / "1024" # comment，旧 unquote 把引号连同
# 注释原样保留为值，旧 write_key_value 因值含空白/#再包一层双引号写出。
# 双引号外层形态（""1024" # …"）strict parse 必然畸形，由 parse_env_text 的
# 剥壳自愈处理；单引号内层形态（"'2.0' # …"）解析后是合法字符串 '<q>v<q> # c'，
# 不抛错、静默保留——运行时 compose 把它当字面值，docker --cpus 收到带引号
# 注释的非法串。识别规则：解析后的值以匹配引号包裹的内容开头、紧随其后是
# 空白+#（注释形态）——这不是任何合法旋钮值的形态（旋钮语义见下）。
# 数字型旋钮非数字内容本身就是损坏判定依据（评审口径）；字符串型旋钮的
# 合法值（模型名/URL/域名/比率）也不会以「引号包裹+注释形态」开头。
NUMERIC_KNOBS = {
    "YX_BUDGET_CREDITS_PER_MTOK", "YX_BUDGET_RESERVE_IMAGE", "YX_BUDGET_RESERVE_TEXT",
    "YX_IMAGE_QUOTA_ENABLED", "YX_INSTANCE_CPUS", "YX_INSTANCE_MEMORY_MB",
    "YX_INSTANCE_PIDS_LIMIT", "YX_INSTANCE_START_TIMEOUT_MS",
    "YX_RADAR_CONTACT_DAILY_LIMIT", "YX_RADAR_LOOKBACK_DAYS", "YX_RADAR_MAX_PAGES_PER_RUN",
    "YX_STUDIO_BACKGROUND_CONCURRENCY", "YX_USD_PER_CNY",
}
NUMERIC_RE = re.compile(r"^\d+(?:\.\d+)?$")
# corruption 模式：值 = <引号>内容<同引号><空白>#…（引号成对、内容是任意非该引号字符）
CORRUPT_SQ_RE = re.compile(r"^'([^']*)'\s+#", re.DOTALL)
CORRUPT_DQ_RE = re.compile(r'^"((?:[^"\\]|\\.)*)"\s+#', re.DOTALL)

def detect_corruption(key, value):
    """识别旧 writer 损坏的旋钮值 → (repaired_value, None) 或 (None, reason)。
    返回 (None, None) 表示无损坏嫌疑。"""
    m = CORRUPT_SQ_RE.match(value)
    if m:
        return m.group(1), "single-quote"
    m = CORRUPT_DQ_RE.match(value)
    if m:
        return _decode_dq_escapes(m.group(1)), "double-quote"
    return None, None

def cmd_write(args):
    host_root = args.host_root.rstrip("/")
    warnings = []

    # 1) 宽容解析现有 .env.staging（不存在=全新初始化）
    existing = {}
    dup_keys = []
    repaired_keys = []
    if os.path.exists(args.env_file):
        try:
            existing, dup_keys, repaired_keys = read_env_file(args.env_file, dup_policy="last-wins")
        except ValueError as e:
            print(f"[staging-env-write] FAIL: .env.staging 解析失败，拒绝启动（修正或删除后重跑）：\n{e}", file=sys.stderr)
            return 2

    # 2) pin 密钥：secrets 文件是唯一持久真相源；缺失才生成
    pin_keys = sorted(k for k, (c, _) in TABLE.items() if c == "pin")
    secrets_values = {}
    if os.path.exists(args.secrets_file):
        try:
            secrets_values, _, _ = read_env_file(args.secrets_file)
        except ValueError as e:
            print(f"[staging-env-write] FAIL: {args.secrets_file} 损坏（它是生成物，可删除后重跑重新生成）:\n{e}", file=sys.stderr)
            return 2
    regenerated = []
    for key in pin_keys:
        if key not in secrets_values or not secrets_values[key]:
            secrets_values[key] = gen_hex() if key != "LITELLM_MASTER_KEY" else f"sk-{secrets.token_hex(16)}"
            regenerated.append(key)
    # secrets 文件落盘（0600；O_NOFOLLOW+regular file 校验，三审 P3-3 小硬化——
    # 该文件是 pin 密钥的唯一持久权威输入，软链劫持会直接换掉预发信任根）。
    if not write_secret_file(args.secrets_file, pin_keys, secrets_values):
        return 2

    # 3) 密钥覆盖侦测：.env.staging 里既有 pin 值若与 secrets 文件不一致，
    #    说明是手改/复制生产残留——被纠正，记入警告（这正是二审阻断项的修复点）。
    overridden = []
    for key in pin_keys:
        if key in existing and existing[key] and existing[key] != secrets_values[key]:
            overridden.append(key)

    # 4) 未知键侦测（不在归类表里的全部丢弃并警告）
    unknown = sorted(k for k in existing if k not in TABLE)

    # 5) 旋钮保留（四审 P2-1：旧 writer 损坏形态必须修复或拒绝，不得静默保留）
    knob_keys = sorted(k for k, (c, _) in TABLE.items() if c == "knob")
    knobs = {}
    corrupt_repaired = []
    for key in knob_keys:
        if key not in existing or existing[key] == "":
            continue
        value = existing[key]
        repaired_value, form = detect_corruption(key, value)
        if form is not None:
            if key in NUMERIC_KNOBS and not NUMERIC_RE.match(repaired_value):
                print(f"[staging-env-write] FAIL: 旋钮 {key} 的值疑似旧版损坏形态（{form} 引号+注释），剥壳结果 {repaired_value!r} 不是合法数字——拒绝启动，人工删除该行或改正后重跑", file=sys.stderr)
                return 2
            corrupt_repaired.append(key)
            value = repaired_value
        elif key in NUMERIC_KNOBS and not NUMERIC_RE.match(value):
            # 数字旋钮的非数字内容本身就是损坏判定依据（评审口径）——拒绝而非保留
            print(f"[staging-env-write] FAIL: 数字旋钮 {key} 的值 {value!r} 不是数字——疑似损坏/误粘贴，拒绝启动，人工删除该行或改正后重跑", file=sys.stderr)
            return 2
        knobs[key] = value

    # 6) 重写 .env.staging（0600）
    sv = structure_values(host_root)
    fd = os.open(args.env_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write("# 预发环境配置——本文件是 staging-env-write.py 的全量生成物，每次 init/up 重写。\n")
        f.write("# 手改/复制生产 .env 不会存活：结构/密钥/付费/A5 全部强制归类处理；\n")
        f.write("# 只有「旋钮」段的白名单键保留用户值。重复键与语法畸形会被拒绝。\n\n")

        f.write("# ── 结构（强制预发偏移，与生产同机共存的生命线）──\n")
        for key in sorted(sv):
            write_key_value(f, key, sv[key])
        f.write("\n# ── 密钥（独立随机，固定于 .env.staging.secrets；复制生产的值不存活）──\n")
        for key in pin_keys:
            write_key_value(f, key, secrets_values[key])
        f.write("\n# ── 付费/上游（强制 mock——预发设计上没有真实付费输入路径）──\n")
        for key in sorted(MOCK_VALUES):
            write_key_value(f, key, MOCK_VALUES[key])
        f.write("\n# ── A5 付费试点（预发不承载：全部强制空 + 激活闸 COMPOSE_PROFILES 强制空）──\n")
        for key in sorted(k for k, (c, _) in TABLE.items() if c == "a5"):
            if key == "COMPOSE_PROFILES":
                # 研学后端 PG 切换排练（工作包 2-1）：旋钮 YX_STUDY_PG_ON 非空时
                # 预发必须把 study-pg 编进 profile——否则 rehearsal 会落在「开关在场
                # 但 PG 容器不在场」的半激活态（如实失败形态，排练不了切换）。
                write_key_value(f, key, "study-pg" if knobs.get("YX_STUDY_PG_ON") else "")
            else:
                write_key_value(f, key, "")
        f.write("\n# ── 构建/发布产物与生产运营钉：不写进本文件（镜像/批次只来自 release-manifest──\n")
        f.write("# 实证：env-file 链早文件的空值会盖掉后文件非空值，写空行会把 manifest 供给打死）──\n")
        f.write("\n# ── 旋钮（白名单内唯一保留用户值的类别）──\n")
        for key in sorted(knobs):
            write_key_value(f, key, knobs[key])
    os.chmod(args.env_file, 0o600)

    # 7) 报告（诚实声明纠正动作——二审要求「拒绝或纠正」可观测）
    if regenerated:
        print(f"  新生成 pin 密钥：{len(regenerated)} 个（首次或 secrets 文件缺失）")
    if overridden:
        print(f"  ⚠️  纠正了 {len(overridden)} 个与生成物不符的密钥值（手改/复制生产残留）：{'、'.join(overridden[:6])}{'…' if len(overridden) > 6 else ''}")
    if unknown:
        print(f"  ⚠️  丢弃 {len(unknown)} 个不在归类表里的键（未分类变量不许逃逸）：{'、'.join(unknown[:8])}{'…' if len(unknown) > 8 else ''}")
    if dup_keys:
        print(f"  ⚠️  重复键 {len(set(dup_keys))} 个已按末行生效纠正（重写结果唯一，异形注入多以此形态出现）：{'、'.join(sorted(set(dup_keys))[:6])}")
    if repaired_keys:
        print(f"  ⚠️  自愈修复 {len(set(repaired_keys))} 个旧版改写器损坏键（双层引号坏值逐层剥壳重解析）：{'、'.join(sorted(set(repaired_keys))[:6])}")
    if corrupt_repaired:
        print(f"  ⚠️  自愈修复 {len(set(corrupt_repaired))} 个旧版损坏旋钮（引号+注释形态，剥壳取真值）：{'、'.join(sorted(set(corrupt_repaired))[:6])}")
    a5_count = sum(1 for k, (c, _) in TABLE.items() if c == "a5")  # COMPOSE_PROFILES 已在 a5 类中
    print(f"  .env.staging 已重写：结构 {len(sv)} 强制 / 密钥 {len(pin_keys)} 独立 / 付费 {len(MOCK_VALUES)} mock / A5 {a5_count} 显式清空 / 旋钮 {len(knobs)} 保留 / build+运营钉 {sum(1 for k,(c,_) in TABLE.items() if c in ('build','prod-pin'))} 不写入")
    return 0

def cmd_print_table():
    classes = {}
    for key, (cls, desc) in sorted(TABLE.items()):
        classes.setdefault(cls, []).append((key, desc))
    order = [("pin", "密钥（独立随机生成一次并固定）"),
             ("structure", "结构（强制预发偏移）"),
             ("mock", "付费/上游（强制 mock 或空）"),
             ("a5", "A5 付费试点（强制空）"),
             ("build", "构建/发布产物（强制空）"),
             ("prod-pin", "生产运营钉（强制空）"),
             ("knob", "旋钮（保留用户值）")]
    total = 0
    for cls, title in order:
        rows = classes.get(cls, [])
        total += len(rows)
        print(f"\n## {title}——{len(rows)} 个")
        for key, desc in rows:
            print(f"  {key} — {desc}")
    print(f"\n合计 {total} 个变量（base compose 105 个插值〔已含 COMPOSE_PROFILES 激活闸〕+ handbook overlay 独有 2 个）")

def cmd_list_compose_vars(compose_files):
    names = set()
    for path in compose_files:
        with open(path, encoding="utf-8") as f:
            for m in re.finditer(r"\$\{([A-Za-z_][A-Za-z0-9_]*)", f.read()):
                names.add(m.group(1))
    for n in sorted(names):
        print(n)

def cmd_check_coverage(compose_files):
    """归类表必须覆盖 compose 全部插值变量——新增变量未归类即失败（合并门禁用）。"""
    names = set()
    for path in compose_files:
        if not os.path.exists(path):
            continue
        with open(path, encoding="utf-8") as f:
            for m in re.finditer(r"\$\{([A-Za-z_][A-Za-z0-9_]*)", f.read()):
                names.add(m.group(1))
    missing = sorted(n for n in names if n not in TABLE)
    extra = sorted(k for k in TABLE if k not in names and k != "COMPOSE_PROFILES")
    rc = 0
    if missing:
        print(f"FAIL: {len(missing)} 个 compose 插值变量未归类：{'、'.join(missing)}——在 staging-env-write.py 的 TABLE 归类后才能合并", file=sys.stderr)
        rc = 1
    if extra:
        # extra 只是提示（变量可能已从 compose 删除），不阻断
        print(f"NOTE: {len(extra)} 个表内键不在当前 compose 插值中（可能已移除）：{'、'.join(extra)}")
    if not missing:
        print(f"OK: compose 全部 {len(names)} 个插值变量均已归类")
    return rc

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--env-file", default=".env.staging")
    ap.add_argument("--secrets-file", default=".env.staging.secrets")
    ap.add_argument("--host-root", default="/var/lib/yx-staging")
    ap.add_argument("--print-table", action="store_true")
    ap.add_argument("--list-compose-vars", nargs="*")
    ap.add_argument("--check-coverage", nargs="*")
    args = ap.parse_args()
    if args.print_table:
        cmd_print_table()
        return 0
    if args.list_compose_vars is not None:
        cmd_list_compose_vars(args.list_compose_vars)
        return 0
    if args.check_coverage is not None:
        return cmd_check_coverage(args.check_coverage)
    return cmd_write(args)

if __name__ == "__main__":
    sys.exit(main())
