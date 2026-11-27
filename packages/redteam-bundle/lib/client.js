/**
 * RedTeam 控制台 —— 浏览器半侧（手写 bundle）
 *
 * 格式与外壳的模块加载器一致：window.__ModuleLoader__.load({ id, factory })。
 * id 必须等于包名（clientModules 以 manifest 包名作为浏览器模块身份）。
 * 基座外无依赖：只用平台 seed 里的 react 与 ctx.slots。
 */
window.__ModuleLoader__.load({
  id: 'dsh-redteam-mode',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const rawH = React.createElement

    /* ── Markdown 展示 ────────────────────────────────────────────────────────
       面板里的提示文案、技能正文、模型回报/证据等大量文本本身是 Markdown。
       以前直接当纯文本塞进 React，用户会看到 `**粗体**`、`` `命令` ``、`## 标题`
       这些标记符号。这里做一层**安全**的轻量渲染：只生成 React 元素，绝不拼 HTML，
       因此模型/用户内容里的 `<script>` 只会按文本显示。
       行内规则：`**粗体**`、`` `行内代码` ``；块规则：标题、列表、表格、引用、
       围栏代码块、分隔线、段落。单个 `*`（通配符/乘法/证书 SAN）保持原样，避免误伤。 */

    /** 行内 Markdown → React 节点（不处理 HTML）。 */
    const renderInline = (text, depth) => {
      if (typeof text !== 'string' || text === '') return text
      if (text.indexOf('**') < 0 && text.indexOf('`') < 0) return text
      const level = depth || 0
      if (level > 4) return text
      const re = /(`[^`\n]+`|\*\*[^\n]+?\*\*)/g
      const out = []
      let last = 0
      let m
      while ((m = re.exec(text)) !== null) {
        if (m.index > last) out.push(text.slice(last, m.index))
        const token = m[0]
        if (token.charCodeAt(0) === 96) {
          out.push(rawH('code', { key: 'c' + m.index, className: 'rt-inline-code' }, token.slice(1, -1)))
        } else {
          /* 技术文本里的 /** 与 **\/ 很常见（URL 通配、glob、脱敏星号），
             不要把它们误判成 Markdown 粗体。真正的粗体两侧不会紧贴路径分隔符。 */
          const before = m.index > 0 ? text[m.index - 1] : ''
          const after = m.index + token.length < text.length ? text[m.index + token.length] : ''
          const inner = token.slice(2, -2)
          if (/[\\/]/.test(before) || /[\\/]/.test(after)
            || inner.startsWith('/') || inner.endsWith('/')
            || before === '*' || after === '*' || /^[/*\s]+$/.test(inner)) {
            out.push(token)
          } else {
            out.push(rawH('strong', { key: 'b' + m.index }, renderInline(inner, level + 1)))
          }
        }
        last = m.index + token.length
      }
      if (out.length === 0) return text
      if (last < text.length) out.push(text.slice(last))
      return rawH(React.Fragment, null, ...out)
    }

    /* 这些容器里是代码/原始报文，必须逐字显示，不能把 `*` 当 Markdown。 */
    const MD_RAW_TAGS = new Set(['pre', 'code', 'textarea', 'option', 'script', 'style'])
    const MD_RAW_CLASS = /(?:^|\s)(?:rt-mono|rt-rep-http|rt-atest-notes|rt-textarea)(?:\s|$)/

    /**
     * 包一层 createElement：字符串子节点统一走行内 Markdown。
     * 这样不用逐个改几十处 `h('div', null, x.note)`，动态字段（模型写的回报、
     * 漏洞备注、技能描述、测试记录）也会一起生效。props 里的 title/value 不动。
     */
    const h = (type, props, ...children) => {
      if (children.length > 0
        && (typeof type !== 'string' || !MD_RAW_TAGS.has(type))
        && !(props && typeof props.className === 'string' && MD_RAW_CLASS.test(props.className))) {
        let changed = false
        const mapped = children.map((child) => {
          if (typeof child !== 'string') return child
          const rich = renderInline(child)
          if (rich !== child) changed = true
          return rich
        })
        if (changed) children = mapped
      }
      return rawH(type, props, ...children)
    }

    /** 敏感值默认掩码：口令/密钥不在首屏直显，点击才展开；复制仍走原值。 */
    function SecretText(props) {
      const value = String(props.value === undefined || props.value === null ? '' : props.value)
      const [shown, setShown] = React.useState(false)
      if (value === '') return h('span', { className: 'rt-secret-none' }, props.empty || "Not recorded")
      return h('span', {
        className: props.className || 'rt-mono',
        style: { display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: '100%' },
      },
        h('span', { style: { wordBreak: 'break-all' } }, shown ? value : '••••••••'),
        h('button', {
          className: 'rt-btn', style: { padding: '0 6px', fontSize: 11 },
          onClick: (e) => { e.stopPropagation(); setShown((v) => !v) },
        }, shown ? "Hidden" : "Show"))
    }

    const splitTableRow = (line) => {
      /* 表格单元格里的 `\|` 是转义后的竖线（报告里的资产名/证据可能出现），
         不能直接按 `|` 切，否则整行会错位。 */
      const s = line.trim().replace(/^\|/, '').replace(/\|$/, '')
      const cells = []
      let cur = ''
      for (let i = 0; i < s.length; i += 1) {
        const ch = s[i]
        if (ch === '\\' && s[i + 1] === '|') { cur += '|'; i += 1; continue }
        if (ch === '|') { cells.push(cur.trim()); cur = ''; continue }
        cur += ch
      }
      cells.push(cur.trim())
      return cells
    }

    const isTableSep = (line) => /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line)

    /**
     * 块级 Markdown 渲染（技能正文、Markdown 攻击文件）。
     * 支持标题 / 段落 / 有序无序列表 / 表格 / 引用 / 围栏代码 / 分隔线。
     */
    function Markdown(props) {
      const text = String(props.text === undefined || props.text === null ? '' : props.text)
      const lines = text.replace(/\r\n?/g, '\n').split('\n')
      const out = []
      let i = 0
      let key = 0
      while (i < lines.length) {
        const line = lines[i]
        if (line.trim() === '') { i += 1; continue }

        /* 围栏代码：内部原样显示，不做行内解析 */
        const fence = /^\s*```\s*([\w.+-]*)\s*$/.exec(line)
        if (fence !== null) {
          const body = []
          i += 1
          while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { body.push(lines[i]); i += 1 }
          if (i < lines.length) i += 1
          out.push(rawH('pre', { key: 'f' + key++, className: 'rt-md-code' },
            rawH('code', fence[1] ? { 'data-lang': fence[1] } : null, body.join('\n'))))
          continue
        }

        /* 标题：`#` 在面板里也用 h2 起步，避免一个技能标题把版面撑爆 */
        const heading = /^(#{1,6})\s+(.*)$/.exec(line)
        if (heading !== null) {
          out.push(rawH('h' + Math.min(heading[1].length + 1, 6), { key: 'h' + key++ },
            renderInline(heading[2])))
          i += 1
          continue
        }

        if (/^\s*(?:---|\*\*\*|___)\s*$/.test(line)) {
          out.push(rawH('hr', { key: 'r' + key++ }))
          i += 1
          continue
        }

        /* 引用：内部继续按 Markdown 渲染 */
        if (/^\s*>\s?/.test(line)) {
          const body = []
          while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
            body.push(lines[i].replace(/^\s*>\s?/, ''))
            i += 1
          }
          out.push(rawH('blockquote', { key: 'q' + key++ },
            rawH(Markdown, { text: body.join('\n') })))
          continue
        }

        /* 表格：表头 + 分隔行 + 数据行 */
        if (line.indexOf('|') >= 0 && i + 1 < lines.length && isTableSep(lines[i + 1])) {
          const head = splitTableRow(line)
          i += 2
          const rows = []
          while (i < lines.length && lines[i].trim() !== '' && lines[i].indexOf('|') >= 0) {
            rows.push(splitTableRow(lines[i]))
            i += 1
          }
          out.push(rawH('table', { key: 't' + key++ },
            rawH('thead', null, rawH('tr', null,
              head.map((cell, ci) => rawH('th', { key: 'th' + ci }, renderInline(cell))))),
            rawH('tbody', null, rows.map((row, ri) => rawH('tr', { key: 'tr' + ri },
              head.map((_, ci) => rawH('td', { key: 'td' + ci }, renderInline(row[ci] || ''))))))))
          continue
        }

        /* 列表：简单列表（技能文档绝大多数是平铺的）；缩进子项按同级展示，不丢内容 */
        const list = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line)
        if (list !== null) {
          const ordered = /^\d/.test(list[1])
          const items = []
          while (i < lines.length) {
            const item = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i])
            if (item === null) break
            let body = item[2]
            i += 1
            /* 续行：空行或下一个列表项之前的内容并进本项 */
            while (i < lines.length && lines[i].trim() !== ''
              && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])
              && !/^\s*```/.test(lines[i])
              && !/^(#{1,6})\s+/.test(lines[i])) {
              body += '\n' + lines[i].trim()
              i += 1
            }
            items.push(rawH('li', { key: 'li' + key++ }, renderInline(body)))
          }
          out.push(rawH(ordered ? 'ol' : 'ul', { key: 'l' + key++ }, items))
          continue
        }

        /* 段落：遇到空行或下一个块级结构结束；保留换行（CSS white-space: pre-wrap） */
        const para = [line]
        i += 1
        while (i < lines.length && lines[i].trim() !== ''
          && !/^\s*```/.test(lines[i])
          && !/^(#{1,6})\s+/.test(lines[i])
          && !/^\s*>\s?/.test(lines[i])
          && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])
          && !/^\s*(?:---|\*\*\*|___)\s*$/.test(lines[i])
          && !(lines[i].indexOf('|') >= 0 && i + 1 < lines.length && isTableSep(lines[i + 1]))) {
          para.push(lines[i])
          i += 1
        }
        out.push(rawH('p', { key: 'p' + key++ }, renderInline(para.join('\n'))))
      }
      return rawH('div', { className: props.className || 'rt-markdown', style: props.style }, out)
    }

    /**
     * 把"名字"压成可比较的形态：只留字母/数字/汉字，并解掉 DSH 的路径转义。
     *
     * 用于「会话标题 → 靶标」反查：标题是**工作目录名**，靶标名来自演练单位名，
     * 两者经常只差括号/连字符/空格（`示例集团（控股）股份有限公司` vs
     * `示例集团-控股-股份有限公司`），目录名还可能是转义形态。
     * @param value - 会话标题或靶标名。
     * @returns 压缩后的比较键。
     */
    const squashName = (value) => String(value || '')
      .replace(/~([0-9a-fA-F]{4})/g, (m, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/[^0-9a-zA-Z\u4e00-\u9fff]+/g, '')
      .toLowerCase()

    /**
     * 会话标题里出现的靶标 id（不依赖绑定表的兜底）。
     *
     * 实测场景：升级前建的会话在落盘绑定表里没有记录，切过去时面板一路回落到
     * "最后一次绑定"，看着像没跟随。标题反查能覆盖这类会话 —— 前提是标题确实
     * 指向原始路径（能解码成中文）；只有目录基名时匹配不上，属于预期内的放弃。
     * 命中多个时取**名字最长**的（避免"电力"这类短名抢走"某某电力股份有限公司"）。
     * @param title - 会话标题（`displayTitle`）。
     * @param list - 靶标名册（`[{ id, name }]`）。
     * @returns 靶标 id，或 null。
     */
    const engagementByTitle = (title, list) => {
      const hay = squashName(title)
      if (hay.length < 3) return null
      const hits = (list || [])
        .map((x) => ({ x: x, key: squashName(x.name || x.id) }))
        .filter((h) => h.key.length >= 3 && (hay.includes(h.key) || h.key.includes(hay)))
        .sort((a, b) => b.key.length - a.key.length)
      return hits.length ? hits[0].x.id : null
    }

    /*
     * 布局接缝：AppFrame 是 display:grid（sidebar | 1fr | details），
     * shell.overlay 是它内部 position:absolute;inset:0 的浮动层，带稳定属性
     * data-shell-overlay。面板打开且详情栏关闭时，用 :has() 给 frame 加
     * padding-right，让中栏（1fr）主动收窄 —— 面板常驻但不遮挡对话。
     * 右侧栏打开时 frame 失去对应 collapsed 属性，面板滑出隐藏、宽度让回右侧栏。
     * 注意属性名随 DSH 版本变化，这里同时兼容旧 data-details-collapsed 与新 data-rightbar-collapsed。
     */
    /* 样式表在 ./styles.js（唯一维护点）。浏览器半侧不能运行期 import，
       这里放占位符，由 bundle 的 build.mjs 在生成 lib/client.js 时替换成正文。 */
    const CSS = `
:root{--rt-dock-w:620px}
/* 右侧栏收起时给 frame 加内边距，中栏主动收窄。属性名跨 DSH 版本兼容：\n   旧版 details 栏 data-details-collapsed，新版 rightbar 栏 data-rightbar-collapsed。 */\ndiv:has(> [data-shell-overlay] .rt-dock[data-open="1"])[data-details-collapsed],\ndiv:has(> [data-shell-overlay] .rt-dock[data-open="1"])[data-rightbar-collapsed]{padding-right:var(--rt-dock-w)}
/* Windows Electron 的桌面标题栏是 webview 上方的 chrome（含最小化/最大化/关闭）。
   面板是 absolute overlay，不能从 y=0 起，否则会盖住系统按钮，按钮也会落在拖拽区里。
   用 DSH 布局发布的 chrome 高度变量；普通 web 没有变量时回退 0。 */
.rt-dock{position:absolute;top:var(--dsh-frame-chrome-top,var(--dsh-frame-top-clearance,var(--dsh-windows-titlebar-height,0px)));right:0;bottom:0;z-index:20;display:flex;flex-direction:column;
  background:var(--dsw-alias-bg-layer-1);border-left:1px solid var(--dsw-alias-border-l1);
  box-shadow:-12px 0 32px rgba(0,0,0,.14);pointer-events:auto;color:var(--dsw-alias-label-primary);
  font-size:13px;line-height:1.5;transition:transform .18s ease,opacity .18s ease}
/* 右侧栏打开（或新版全屏）时让位：滑出隐藏。必须同时否定两个属性名——\n   旧写法只用 :not([data-details-collapsed])，在新 shell 里该属性不存在会导致条件恒真、面板永远打不开。 */\ndiv:has(> [data-shell-overlay] .rt-dock[data-open="1"]):not([data-details-collapsed]):not([data-rightbar-collapsed]) .rt-dock,\ndiv:has(> [data-shell-overlay] .rt-dock[data-open="1"])[data-rightbar-fullscreen] .rt-dock{
  transform:translateX(100%);opacity:0;pointer-events:none}
.rt-grip{position:absolute;left:-3px;top:0;bottom:0;width:6px;cursor:col-resize;background:transparent;z-index:2}
.rt-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.rt-title{font-weight:600;font-size:14px;display:flex;align-items:center;gap:6px;white-space:nowrap}
.rt-dot{width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-brand-primary)}
.rt-spacer{flex:1}
.rt-btn{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:inherit;
  border-radius:6px;padding:3px 9px;font-size:12px;cursor:pointer;font-family:inherit;white-space:nowrap}
.rt-btn:hover{border-color:var(--dsw-alias-border-l2)}
.rt-btn-primary{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base)}
.rt-btn-primary:hover{opacity:.9}
.rt-btn:disabled{opacity:.5;cursor:default}
.rt-tabs{display:flex;flex-wrap:wrap;gap:4px;padding:8px 12px 0;border-bottom:1px solid var(--dsw-alias-border-l1)}
.rt-tabs-groups{border-bottom:none;padding-bottom:0}
.rt-tabs-groups .rt-tab-group{font-size:12px;padding:4px 10px;color:var(--dsw-alias-label-secondary)}
.rt-tabs-groups .rt-tab-group.on{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2)}
.rt-tabs-sub{padding-top:2px;padding-bottom:0}
.rt-tab{padding:6px 12px;border-radius:6px 6px 0 0;cursor:pointer;font-size:12.5px;color:var(--dsw-alias-label-secondary);
  display:inline-flex;align-items:center;gap:5px}
.rt-tab.on{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);font-weight:600}
/* 未读红点：该页签有新内容（新资产/新漏洞/新得分/新步骤…），点开看过就消失 */
.rt-tab-dot{width:7px;height:7px;border-radius:50%;background:#ef4444;flex:none;
  box-shadow:0 0 0 2px color-mix(in srgb, #ef4444 22%, transparent)}
.rt-body{flex:1;min-height:0;display:flex;flex-direction:column}
.rt-split{flex:1;min-height:0;display:flex}
.rt-side{width:200px;flex:none;border-right:1px solid var(--dsw-alias-border-l1);overflow:auto;padding:8px}
.rt-main{flex:1;min-width:0;display:flex;flex-direction:column;overflow:hidden}
.rt-seg{padding:7px 8px;border-radius:6px;cursor:pointer;margin-bottom:4px;border:1px solid transparent}
.rt-seg:hover{background:var(--dsw-alias-bg-layer-2)}
.rt-seg.on{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-brand-primary)}
.rt-seg-cidr{font-family:ui-monospace,Menlo,monospace;font-size:12.5px}
.rt-seg-meta{font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:2px}
.rt-toolbar{display:flex;gap:6px;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);flex-wrap:wrap;align-items:center}
.rt-input{background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);color:inherit;
  border-radius:6px;padding:4px 8px;font-size:12px;font-family:inherit;outline:none;min-width:0}
.rt-input:focus{border-color:var(--dsw-alias-brand-primary)}
.rt-table{flex:1;overflow:auto}
.rt-row{display:grid;grid-template-columns:150px 74px 104px 1.15fr 1fr;gap:8px;padding:6px 10px;
  border-bottom:1px solid var(--dsw-alias-border-l1);align-items:center;cursor:pointer;font-size:12.5px}
.rt-row:hover{background:var(--dsw-alias-bg-layer-2)}
.rt-row.head{cursor:default;color:var(--dsw-alias-label-secondary);font-size:11.5px;font-weight:600;position:sticky;top:0;
  background:var(--dsw-alias-bg-layer-1);z-index:1}
.rt-row.head:hover{background:var(--dsw-alias-bg-layer-1)}
.rt-mono{font-family:ui-monospace,Menlo,monospace}
.rt-tag{display:inline-block;padding:0 5px;border-radius:4px;font-size:11px;margin-right:4px;
  border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);white-space:nowrap}
.rt-tag-passive{color:#8b5cf6;border-color:#8b5cf655;background:#8b5cf61a}
.rt-tag-active{color:#f59e0b;border-color:#f59e0b55;background:#f59e0b1a}
.rt-tag-live{color:#10b981;border-color:#10b98155;background:#10b9811a}
.rt-tag-warn{color:#ef4444;border-color:#ef444455;background:#ef44441a}
/* 纪律提示条：不满足交付要求（非冰蝎/哥斯拉马、没有 suo5 隧道）时顶在区块最上方 */
.rt-hint{border-radius:6px;padding:7px 9px;margin-bottom:8px;font-size:11.5px;line-height:1.6;
  border:1px dashed #ef444488;background:#ef44440f;color:var(--dsw-alias-label-primary)}
.rt-hint b{color:#ef4444}
.rt-tag-dead{color:var(--dsw-alias-label-secondary)}
.rt-expand{grid-column:1/-1;padding:8px 4px 10px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.rt-kv{display:flex;gap:8px;margin-bottom:3px;align-items:baseline}
.rt-kv b{color:var(--dsw-alias-label-primary);font-weight:600;min-width:64px;flex:none}
/* 图谱视图已移除（见 AssetsTab：资产关系由「域名维度」与 redteam_attack_path 工具承担） */
.rt-pane{flex:1;overflow:auto;padding:12px}
.rt-card{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:10px;margin-bottom:10px;background:var(--dsw-alias-bg-layer-2)}
.rt-card h4{margin:0 0 6px;font-size:13px}
.rt-textarea{width:100%;min-height:260px;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);
  color:inherit;border-radius:6px;padding:8px;font-size:12.5px;font-family:ui-monospace,Menlo,monospace;
  line-height:1.6;resize:vertical;outline:none;box-sizing:border-box}
.rt-textarea:focus{border-color:var(--dsw-alias-brand-primary)}
.rt-list{width:210px;flex:none;border-right:1px solid var(--dsw-alias-border-l1);overflow:auto;padding:8px}
.rt-item{padding:7px 8px;border-radius:6px;cursor:pointer;margin-bottom:4px;border:1px solid transparent}
.rt-item:hover{background:var(--dsw-alias-bg-layer-2)}
.rt-item.on{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-brand-primary)}
.rt-item-name{font-weight:600;font-size:12.5px}
.rt-item-desc{font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:2px;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.rt-empty{padding:24px;text-align:center;color:var(--dsw-alias-label-secondary);font-size:12.5px}
.rt-err{color:var(--dsw-alias-state-error-primary);font-size:12px;padding:6px 10px}
.rt-foot{padding:8px 12px;border-top:1px solid var(--dsw-alias-border-l1);font-size:11px;
  color:var(--dsw-alias-label-secondary);display:flex;gap:12px;flex-wrap:wrap;align-items:center}
.rt-icon-btn{display:flex;align-items:center;justify-content:center;gap:6px;width:100%;border:1px solid var(--dsw-alias-border-l1);
  background:transparent;color:inherit;border-radius:6px;padding:6px 8px;cursor:pointer;font-family:inherit;font-size:12.5px}
.rt-icon-btn:hover{background:var(--dsw-alias-bg-layer-2)}
.rt-icon-btn.on{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.rt-hbtn{border:1px solid var(--dsw-alias-border-l1);background:transparent;color:inherit;border-radius:6px;
  padding:2px 8px;font-size:12px;cursor:pointer;font-family:inherit;display:flex;align-items:center;gap:5px}
.rt-hbtn:hover{background:var(--dsw-alias-bg-layer-2)}
.rt-hbtn.on{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.rt-test{display:inline-block;padding:0 5px;border-radius:4px;font-size:11px;white-space:nowrap;
  border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary)}
.rt-test-testing{color:#f59e0b;border-color:#f59e0b55;background:#f59e0b1a}
.rt-test-tested{color:#10b981;border-color:#10b98155;background:#10b9811a}
.rt-test-blocked{color:#fff;background:#ef4444;border-color:#ef4444}
.rt-test-abandoned{color:#94a3b8;border-color:#94a3b855;background:#94a3b81a}
.rt-test-no_surface{color:#6366f1;border-color:#6366f155;background:#6366f11a}
.rt-pri{display:inline-block;padding:0 6px;border-radius:4px;font-size:11px;font-weight:600;white-space:nowrap}
.rt-pri-high{color:#fff;background:#ef4444}
.rt-pri-medium{color:#fff;background:#f59e0b}
.rt-pri-low{color:#fff;background:#94a3b8}
.rt-score-row{display:grid;grid-template-columns:16px 62px minmax(0,1fr) 116px 66px;gap:8px;padding:7px 10px;
  border-bottom:1px solid var(--dsw-alias-border-l1);align-items:center;font-size:12.5px;cursor:pointer}
.rt-score-row:hover{background:var(--dsw-alias-bg-layer-2)}
.rt-score-row.head{cursor:default;color:var(--dsw-alias-label-secondary);font-size:11.5px;font-weight:600;
  position:sticky;top:0;background:var(--dsw-alias-bg-layer-1);z-index:1}
.rt-score-detail{grid-column:1/-1;padding:8px 4px 10px;font-size:12px;color:var(--dsw-alias-label-secondary)}
/* 得分目标按合并版的 8 个类别分组：类别头 + 组内按分值升序 */
.rt-score-group{display:flex;align-items:center;gap:8px;padding:7px 10px 5px;margin-top:2px;
  font-size:12px;font-weight:600;border-top:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2)}
.rt-score-group:first-child{border-top:none}
.rt-score-group .rt-sg-sub{font-weight:400;font-size:11px;color:var(--dsw-alias-label-secondary)}
/* ── 会话与入口：每张卡片分「标题行 / 关键事实 / 可用命令 / 备注」四段，避免一行糊在一起 ── */
.rt-sess-facts{display:flex;flex-direction:column;gap:2px;margin-top:5px}
.rt-sess-fact{display:flex;gap:6px;font-size:11.5px;line-height:1.5}
.rt-sess-fact>b{flex:none;min-width:62px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.rt-sess-fact>span{min-width:0;overflow-wrap:anywhere}
.rt-sess-cmd{margin-top:6px}
.rt-sess-cmd>b{display:block;font-size:11px;color:var(--dsw-alias-label-secondary);margin-bottom:3px;font-weight:600}
.rt-sess-fold{margin-top:6px;font-size:11.5px}
.rt-sess-fold>summary{cursor:pointer;color:var(--dsw-alias-label-secondary);user-select:none}
.rt-sess-fold>summary:hover{color:var(--dsw-alias-label-primary)}
.rt-score-row .rt-scope{font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.rt-score-form{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:6px}
.rt-score-form input,.rt-score-form select{width:100%;box-sizing:border-box}
.rt-vrow{display:grid;grid-template-columns:62px minmax(0,1fr) 132px 108px 74px 52px;gap:8px;padding:6px 10px;
  border-bottom:1px solid var(--dsw-alias-border-l1);align-items:center;font-size:12.5px;cursor:pointer}
.rt-vrow:hover{background:var(--dsw-alias-bg-layer-2)}
.rt-vrow.head{cursor:default;color:var(--dsw-alias-label-secondary);font-size:11.5px;font-weight:600;
  position:sticky;top:0;background:var(--dsw-alias-bg-layer-1);z-index:1}
.rt-vdetail{grid-column:1/-1;padding:8px 4px 10px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.rt-vdetail .rt-kv{margin-bottom:4px}
.rt-actions{display:flex;gap:6px;margin-top:6px}
.rt-section{padding:8px 10px 2px;font-size:11.5px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.rt-link{color:var(--dsw-alias-brand-primary);text-decoration:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rt-link:hover{text-decoration:underline}
.rt-full{position:fixed;top:var(--dsh-frame-chrome-top,var(--dsh-frame-top-clearance,var(--dsh-windows-titlebar-height,0px)));right:0;bottom:0;left:0;z-index:60;display:flex;flex-direction:column;
  background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5;
  border-top:3px solid var(--dsw-alias-brand-primary)}
.rt-full .rt-head{padding:12px 18px}
.rt-full .rt-tabs{padding:10px 18px 0;gap:6px;flex-wrap:wrap}
.rt-full .rt-side{width:260px}
.rt-full .rt-list{width:280px}
.rt-full .rt-row{grid-template-columns:190px 90px 130px 1.4fr 1.2fr}
.rt-full .rt-vrow{grid-template-columns:80px minmax(0,1.6fr) 200px 150px 90px 64px}
.rt-full .rt-pane{padding:18px}
.rt-full .rt-textarea{min-height:60vh}
.rt-full .rt-foot{padding:10px 18px;font-size:12px}
.rt-full .rt-body{max-width:1400px;width:100%;margin:0 auto;flex:1;min-height:0;display:flex;flex-direction:column}
.rt-chain{flex:1;overflow:auto;padding:10px 12px}
.rt-step{display:flex;gap:10px;padding:8px 6px;border-left:2px solid var(--dsw-alias-border-l1);margin-left:6px}
.rt-step:last-child{border-left-color:transparent}
.rt-step-dot{width:22px;height:22px;flex:none;border-radius:50%;display:flex;align-items:center;justify-content:center;
  font-size:11px;font-weight:700;color:#fff;background:#64748b;margin-left:-13px}
.rt-step-body{min-width:0}
.rt-step-title{font-weight:600;font-size:13px}
.rt-step-meta{font-size:11.5px;color:var(--dsw-alias-label-secondary);margin-top:2px;word-break:break-word}
.rt-stage-recon{background:#6366f1}
.rt-stage-vuln{background:#f59e0b}
.rt-stage-exploit{background:#ef4444}
.rt-stage-access{background:#10b981}
.rt-stage-pivot{background:#8b5cf6}
.rt-stage-data{background:#0ea5e9}
.rt-stage-other{background:#64748b}
.rt-step-head{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap}
.rt-step-time{font-size:11px;color:var(--dsw-alias-label-secondary);margin-left:auto;white-space:nowrap}
.rt-step-detail{font-size:12px;margin-top:5px;white-space:pre-wrap;word-break:break-word;
  border-left:2px solid var(--dsw-alias-border-l1);padding:2px 0 2px 9px;line-height:1.6}
.rt-chip{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;padding:1px 7px;border-radius:5px;
  border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);margin:4px 5px 0 0;max-width:100%}
.rt-chip>i{font-style:normal;color:var(--dsw-alias-label-secondary);font-size:10.5px}
.rt-chip>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:420px}
.rt-stage-tag{display:inline-block;padding:0 6px;border-radius:4px;font-size:11px;color:#fff;font-weight:600}
.rt-st-recon{background:#6366f1}.rt-st-vuln{background:#f59e0b}.rt-st-exploit{background:#ef4444}
.rt-st-access{background:#10b981}.rt-st-pivot{background:#8b5cf6}.rt-st-data{background:#0ea5e9}.rt-st-other{background:#64748b}
.rt-sev{display:inline-block;padding:0 6px;border-radius:4px;font-size:11px;font-weight:600;border:1px solid transparent}
.rt-sev-critical{color:#fff;background:#b91c1c}.rt-sev-high{color:#fff;background:#ef4444}
.rt-sev-medium{color:#7c2d12;background:#fdba74}.rt-sev-low{color:#1e3a8a;background:#bfdbfe}
.rt-sev-info{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l1)}
.rt-dot-on{display:inline-block;width:7px;height:7px;border-radius:50%;background:#10b981;box-shadow:0 0 0 3px #10b98133}
.rt-dot-off{display:inline-block;width:7px;height:7px;border-radius:50%;background:#ef4444;box-shadow:0 0 0 3px #ef444433}
.rt-dot-unk{display:inline-block;width:7px;height:7px;border-radius:50%;background:#94a3b8;box-shadow:0 0 0 3px #94a3b833}
.rt-sess-grid{display:grid;grid-template-columns:1fr;gap:8px;padding:10px 12px}
.rt-sess{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:9px 10px;background:var(--dsw-alias-bg-layer-2)}
.rt-sess-head{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.rt-sess-title{font-weight:600;font-size:12.5px;font-family:ui-monospace,Menlo,monospace;word-break:break-all}
.rt-sess-sub{font-size:11.5px;color:var(--dsw-alias-label-secondary);margin-top:3px;word-break:break-word}
.rt-code{font-family:ui-monospace,Menlo,monospace;font-size:11px;background:var(--dsw-alias-bg-base);
  border:1px solid var(--dsw-alias-border-l1);border-radius:4px;padding:1px 5px;cursor:pointer;word-break:break-all}
.rt-code:hover{border-color:var(--dsw-alias-brand-primary)}
.rt-evi{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;overflow:hidden;margin-top:8px}
.rt-evi-head{display:flex;align-items:center;gap:8px;padding:5px 9px;background:var(--dsw-alias-bg-layer-2);
  font-size:11.5px;font-weight:600;border-bottom:1px solid var(--dsw-alias-border-l1)}
.rt-evi-body{margin:0;padding:9px 11px;font-family:ui-monospace,Menlo,monospace;font-size:11.5px;line-height:1.6;
  white-space:pre-wrap;word-break:break-word;max-height:340px;overflow:auto;background:var(--dsw-alias-bg-base)}
.rt-evi-body.req{max-height:220px}
.rt-hl-req{color:#10b981;font-weight:600}
.rt-hl-res{color:#0ea5e9;font-weight:600}
.rt-gain{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;font-weight:600;padding:2px 8px;border-radius:12px;
  color:#065f46;background:#a7f3d0;border:1px solid #10b98155}
.rt-total{font-size:20px;font-weight:700;font-family:ui-monospace,Menlo,monospace}
.rt-sidehead{padding:7px 8px 2px;font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);
  display:flex;align-items:center;gap:5px}
.rt-sidehead-btn{cursor:pointer;outline:none;padding:6px 6px 5px;border-radius:5px;user-select:none}
.rt-sidehead-btn:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1)}
.rt-sidehead-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.rt-scope{display:inline-block;padding:0 4px;border-radius:3px;font-size:10px;font-weight:700;line-height:15px;flex:none}
.rt-scope-internal{color:#0e7490;background:#a5f3fc}
.rt-scope-external{color:#9a3412;background:#fed7aa}
/* 「当前测试」的标记：既不是内网也不是外网，用紫色单独区分（避免和外网橙混淆） */
.rt-scope-testing{color:#5b21b6;background:#ddd6fe}
.rt-hits{display:flex;flex-direction:column;gap:6px;margin-top:7px}
.rt-hit{border:1px solid var(--dsw-alias-border-l1);border-left:3px solid #10b981;border-radius:6px;
  padding:7px 9px;background:var(--dsw-alias-bg-layer-2)}
.rt-hit-head{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.rt-hit-idx{width:16px;height:16px;border-radius:50%;background:#10b981;color:#fff;font-size:10.5px;font-weight:700;
  display:inline-flex;align-items:center;justify-content:center;flex:none}
.rt-hit-target{font-family:ui-monospace,Menlo,monospace;font-weight:600;font-size:12px;word-break:break-all}
.rt-hit-time{margin-left:auto;font-size:11px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.rt-hit-evi{font-family:ui-monospace,Menlo,monospace;font-size:11.5px;line-height:1.65;white-space:pre-wrap;word-break:break-word;
  background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);border-radius:5px;padding:6px 8px;margin-top:5px}
.rt-hit-note{font-size:11.5px;color:var(--dsw-alias-label-secondary);margin-top:4px}
.rt-cred{border:1px solid var(--dsw-alias-border-l1);border-left:3px solid #f59e0b;border-radius:6px;
  padding:8px 10px;background:var(--dsw-alias-bg-layer-2);margin-bottom:7px}
.rt-cred-head{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.rt-cred-host{font-family:ui-monospace,Menlo,monospace;font-weight:600;font-size:12.5px;word-break:break-all}
.rt-secret{font-family:ui-monospace,Menlo,monospace;font-size:12.5px;line-height:1.6;background:#fef3c7;color:#78350f;
  border:1px solid #f59e0b66;border-radius:5px;padding:6px 9px;margin-top:6px;white-space:pre-wrap;word-break:break-all;
  user-select:all;cursor:text}
.rt-secret-none{font-family:ui-monospace,Menlo,monospace;font-size:11.5px;color:var(--dsw-alias-state-error-primary);
  border:1px dashed var(--dsw-alias-state-error-primary);border-radius:5px;padding:5px 9px;margin-top:6px}
.rt-cred-meta{font-size:11.5px;color:var(--dsw-alias-label-secondary);margin-top:5px;word-break:break-word}
.rt-stage-score{background:#10b981}
.rt-counted{font-family:ui-monospace,Menlo,monospace;font-size:12px;font-weight:700;color:#065f46;background:#a7f3d0;border:1px solid #10b98155;border-radius:9px;padding:0 7px}
.rt-scorepts{font-size:11.5px;font-weight:700;color:#065f46;background:#a7f3d0;border:1px solid #10b98155;
  border-radius:10px;padding:0 7px;white-space:nowrap}
.rt-livebar{display:flex;align-items:center;gap:7px;padding:7px 12px;border-bottom:1px solid var(--dsw-alias-border-l1);
  background:var(--dsw-alias-bg-layer-2);flex-wrap:wrap}
.rt-live-dot{width:8px;height:8px;border-radius:50%;background:#10b981;flex:none;animation:rt-pulse 1.6s ease-in-out infinite}
.rt-live-dot.idle{background:#94a3b8;animation:none}
@keyframes rt-pulse{0%,100%{opacity:1;box-shadow:0 0 0 0 #10b98166}50%{opacity:.5;box-shadow:0 0 0 5px #10b98100}}
.rt-live-body{padding:8px 12px 2px;max-height:44vh;overflow:auto}
.rt-atest{border:1px solid var(--dsw-alias-border-l1);border-left:3px solid #10b981;border-radius:6px;
  padding:7px 10px;background:var(--dsw-alias-bg-layer-2);margin-bottom:6px}
.rt-atest.past{border-left-color:#94a3b8;opacity:.85}
.rt-atest-head{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.rt-atest-ip{font-family:ui-monospace,Menlo,monospace;font-weight:600;font-size:12.5px;word-break:break-all}
.rt-atest-meta{font-size:11.5px;color:var(--dsw-alias-label-secondary);margin-top:3px;word-break:break-word}
.rt-atest-notes{font-family:ui-monospace,Menlo,monospace;font-size:11px;line-height:1.6;white-space:pre-wrap;
  word-break:break-word;background:var(--dsw-alias-bg-base);border-radius:4px;padding:5px 7px;margin-top:4px;max-height:76px;overflow:auto}
.rt-concl{display:flex;align-items:center;gap:4px;padding:6px 12px;border-bottom:1px solid var(--dsw-alias-border-l1);
  background:var(--dsw-alias-bg-layer-2);flex-wrap:wrap}
.rt-concl-i{display:inline-flex;align-items:baseline;gap:4px;padding:2px 8px;border-radius:6px;cursor:pointer;
  border:1px solid transparent}
.rt-concl-i:hover{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.rt-concl-i.on{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-1)}
.rt-concl-i b{font-family:ui-monospace,Menlo,monospace;font-size:14px;font-weight:700}
.rt-concl-i>span{color:var(--dsw-alias-label-secondary);font-size:11.5px}
.rt-more{color:var(--dsw-alias-brand-primary);font-size:11.5px;cursor:pointer;user-select:none;margin-top:4px;display:inline-block}
.rt-more:hover{text-decoration:underline}
.rt-subtabs{display:flex;gap:4px;padding:6px 10px 0;border-bottom:1px solid var(--dsw-alias-border-l1);align-items:center}
.rt-subtab{padding:4px 10px;border-radius:6px 6px 0 0;cursor:pointer;font-size:12px;color:var(--dsw-alias-label-secondary)}
.rt-subtab.on{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);font-weight:600}
.rt-sevbar{width:3px;border-radius:2px;align-self:stretch;flex:none;margin-right:2px}
/* ── 折叠层次体系 ─────────────────────────────────────────────────────────────
   L1 折叠头 .rt-sec   ：通栏、无圆角无边框、左色条、深底 —— 永远是"扁"的
   L2 内容卡 .rt-atest/.rt-hit/.rt-cred/.rt-evi：内缩、有边框、圆角 —— 立起来
   L3 详情/长文本 .rt-clip-body / .rt-evi-body ：无边框、最浅、等宽
   L4 子项容器 .rt-sec-body：左缩进 + 竖引导线，表明"属于上面那个头"
   ──────────────────────────────────────────────────────────────────────────── */
.rt-sec-wrap{margin:0}
.rt-sec{display:flex;align-items:center;gap:8px;padding:7px 12px 7px 9px;cursor:pointer;
  background:var(--dsw-alias-bg-layer-2);border-left:3px solid var(--dsw-alias-border-l2);
  border-top:1px solid var(--dsw-alias-border-l1);user-select:none;outline:none}
.rt-sec:hover{background:var(--dsw-alias-bg-layer-1)}
.rt-sec:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.rt-sec.flat{cursor:default}
.rt-sec.flat:hover{background:var(--dsw-alias-bg-layer-2)}
.rt-sec-caret{flex:none;width:11px;font-size:10px;color:var(--dsw-alias-label-secondary);text-align:center}
.rt-sec-title{font-weight:600;font-size:13px;white-space:nowrap}
.rt-sec-count{font-size:11.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.rt-sec-sub{font-size:11.5px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rt-sec-right{margin-left:auto;font-size:11px;color:var(--dsw-alias-label-secondary);white-space:nowrap;flex:none}
.rt-sec.t-stage{border-left-color:#8b5cf6}
.rt-sec.t-target{border-left-color:#0ea5e9}
.rt-sec.t-folder{border-left-color:#64748b}
.rt-sec.t-test{border-left-color:#10b981}
.rt-sec.t-queue{border-left-color:#f59e0b}
.rt-sec.t-past{border-left-color:#94a3b8}
.rt-sec-body{margin-left:12px;border-left:1px solid var(--dsw-alias-border-l1);padding:7px 0 3px 10px}
.rt-sec-body>.rt-atest:last-child,.rt-sec-body>.rt-hit:last-child{margin-bottom:2px}
/* 长文本折叠（L3）：默认预览 2 行并渐隐，展开后限高滚动 */
.rt-clip{margin-top:6px}
.rt-clip-head{display:flex;align-items:center;gap:6px}
.rt-clip-label{font-size:11px;color:var(--dsw-alias-label-secondary);font-weight:600}
.rt-clip-body{font-family:ui-monospace,Menlo,monospace;font-size:11.5px;line-height:1.65;white-space:pre-wrap;
  word-break:break-word;background:var(--dsw-alias-bg-base);border-radius:5px;padding:6px 8px;margin-top:3px}
.rt-clip:not(.open) .rt-clip-body{max-height:46px;overflow:hidden;
  -webkit-mask-image:linear-gradient(180deg,#000 55%,transparent);mask-image:linear-gradient(180deg,#000 55%,transparent)}
.rt-clip.open .rt-clip-body{max-height:340px;overflow:auto}
.rt-flow{padding:10px 12px 16px}
.rt-flow-start,.rt-flow-end{font-size:11.5px;color:var(--dsw-alias-label-secondary);padding:4px 0}
.rt-flow-end{font-weight:600;color:var(--dsw-alias-label-primary)}
.rt-flow-link{display:flex;align-items:center;gap:8px;padding:3px 0 3px 10px}
.rt-flow-arrow{color:var(--dsw-alias-border-l2);font-size:11px;flex:none}
.rt-flow-action{font-size:11.5px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rt-flow-action.inferred{opacity:.7;font-style:italic}
.rt-flow-node{border:1px solid var(--dsw-alias-border-l1);border-left:3px solid #10b981;border-radius:8px;
  padding:8px 11px;background:var(--dsw-alias-bg-layer-2);cursor:pointer;outline:none}
.rt-flow-node:hover{border-color:var(--dsw-alias-border-l2)}
.rt-flow-node:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.rt-flow-node.overflow{border-left-color:#94a3b8;opacity:.75}
.rt-flow-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rt-flow-idx{width:18px;height:18px;border-radius:50%;background:#10b981;color:#fff;font-size:11px;font-weight:700;
  display:inline-flex;align-items:center;justify-content:center;flex:none}
.rt-flow-node.overflow .rt-flow-idx{background:#94a3b8}
.rt-flow-name{font-weight:600;font-size:13px}
.rt-flow-pts{margin-left:auto;font-family:ui-monospace,Menlo,monospace;font-size:12.5px;font-weight:700;color:#065f46;
  background:#a7f3d0;border:1px solid #10b98155;border-radius:10px;padding:0 8px;white-space:nowrap}
.rt-flow-pts.off{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);border-color:var(--dsw-alias-border-l1)}
.rt-flow-times{font-size:11px;color:var(--dsw-alias-label-secondary)}
.rt-flow-target{font-family:ui-monospace,Menlo,monospace;font-size:11.5px;margin-top:4px;word-break:break-all;
  color:var(--dsw-alias-label-secondary)}
.rt-flow-gain{font-size:12px;margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rt-flow-detail{margin-top:7px;padding-top:7px;border-top:1px dashed var(--dsw-alias-border-l1)}
.rt-hflow-wrap{flex:1;min-height:0;display:flex;flex-direction:column;overflow:auto}
.rt-hflow{display:flex;align-items:center;gap:0;padding:16px 12px;overflow-x:auto;flex-wrap:nowrap}
.rt-hflow-item{display:flex;align-items:center;flex:none}
.rt-hflow-start,.rt-hflow-end{font-size:11.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap;padding:0 4px}
.rt-hflow-end{font-weight:600;color:var(--dsw-alias-label-primary)}
.rt-hflow-arrow{color:var(--dsw-alias-border-l2);padding:0 5px;font-size:13px;flex:none}
.rt-hflow-node{display:flex;align-items:center;gap:5px;border:1px solid var(--dsw-alias-border-l1);
  border-left:3px solid #10b981;border-radius:7px;padding:5px 8px;background:var(--dsw-alias-bg-layer-2);
  cursor:pointer;white-space:nowrap;outline:none}
.rt-hflow-node:hover{border-color:var(--dsw-alias-border-l2)}
.rt-hflow-node:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.rt-hflow-node.overflow{border-left-color:#94a3b8;opacity:.72}
.rt-hflow-node.open{border-color:var(--dsw-alias-brand-primary)}
.rt-hflow-pts{font-family:ui-monospace,Menlo,monospace;font-size:11.5px;font-weight:700;color:#065f46;background:#a7f3d0;
  border-radius:8px;padding:0 6px}
.rt-hflow-node.overflow .rt-hflow-pts{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1)}
.rt-hflow-name{font-size:11.5px}
.rt-hflow-n{font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.rt-rep-list{padding:10px 12px 14px}
.rt-rep-tools{display:flex;gap:6px;justify-content:flex-end;margin-bottom:8px}
.rt-rep{border:1px solid var(--dsw-alias-border-l1);border-left:3px solid #10b981;border-radius:8px;
  padding:9px 11px;margin-bottom:10px;background:var(--dsw-alias-bg-layer-2)}
.rt-rep-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rt-rep-idx{font-size:15px;color:#10b981;font-weight:700;flex:none}
.rt-rep-name{font-weight:600;font-size:13px}
.rt-rep-meta{font-size:12px;margin-top:4px;color:var(--dsw-alias-label-secondary);word-break:break-word}
.rt-rep-meta b{color:var(--dsw-alias-label-primary);font-weight:600;margin-right:2px}
.rt-rep-missing{font-size:11.5px;color:var(--dsw-alias-state-error-primary);margin-top:6px;
  border:1px dashed var(--dsw-alias-state-error-primary);border-radius:5px;padding:5px 8px}
.rt-rep-req{margin-top:7px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;overflow:hidden}
.rt-rep-req-head{display:flex;align-items:center;gap:7px;padding:4px 8px;font-size:11.5px;font-weight:600;
  background:var(--dsw-alias-bg-layer-1);border-bottom:1px solid var(--dsw-alias-border-l1)}
.rt-rep-http{margin:0;padding:8px 10px;font-family:ui-monospace,Menlo,monospace;font-size:11.5px;line-height:1.6;white-space:pre-wrap;word-break:break-word;max-height:240px;overflow:auto;background:var(--dsw-alias-bg-base)}
/* ── 报告里的「这一步怎么来的」：动作步骤 / 命令 / 凭据 / 隧道 ───────────── */
.rt-rep-trace{margin-top:8px;border:1px solid var(--dsw-alias-border-l1);border-radius:7px;padding:8px 10px;
  background:var(--dsw-alias-bg-base)}
.rt-rep-trace-head{display:flex;align-items:center;gap:7px;margin-bottom:5px}
.rt-rep-trace-title{font-weight:600;font-size:12.5px}
.rt-rep-trace-how{font-size:12px;color:var(--dsw-alias-label-secondary);margin-bottom:6px}
.rt-rep-step{border-left:2px solid var(--dsw-alias-border-l1);padding:2px 0 6px 9px;margin-bottom:6px}
.rt-rep-step-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.rt-rep-step-no{width:17px;height:17px;border-radius:50%;background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base);
  font-size:10.5px;display:flex;align-items:center;justify-content:center;flex:none}
.rt-rep-step-title{font-weight:600;font-size:12.5px}
.rt-rep-step-detail{font-size:12px;color:var(--dsw-alias-label-secondary);margin-top:2px}
.rt-rep-step-cmd{font-size:11.5px;margin-top:4px;display:flex;gap:6px;align-items:flex-start;flex-wrap:wrap}
.rt-rep-step-cmd .rt-mono{background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);
  border-radius:5px;padding:2px 6px;word-break:break-all}
.rt-rep-step-result{font-size:11.5px;margin-top:3px;word-break:break-word}
.rt-rep-src{margin-top:6px;padding-top:6px;border-top:1px dashed var(--dsw-alias-border-l1)}
.rt-rep-src-title{font-weight:600;font-size:12px;margin-bottom:3px}
/* ── 全链路攻击路径图 ─────────────────────────────────────────────── */
.rt-ap{padding:10px 12px 18px;overflow:auto}
.rt-ap-stage{margin-bottom:2px}
.rt-ap-head{display:flex;align-items:center;gap:8px;padding:7px 10px;background:var(--dsw-alias-bg-layer-2);
  border-left:4px solid #64748b;border-top:1px solid var(--dsw-alias-border-l1);border-radius:6px 6px 0 0}
.rt-ap-no{width:20px;height:20px;border-radius:5px;color:#fff;font-size:11px;font-weight:700;flex:none;
  display:inline-flex;align-items:center;justify-content:center}
.rt-ap-name{font-weight:700;font-size:13.5px}
.rt-ap-en{font-size:10px;color:var(--dsw-alias-label-secondary);letter-spacing:.3px}
.rt-ap-phase{font-size:10.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.rt-ap-goal{display:flex;align-items:baseline;gap:8px;padding:6px 10px 6px 9px;font-size:12px;
  border-left:4px solid #64748b;background:var(--dsw-alias-bg-layer-1)}
.rt-ap-goal-tag{font-size:10.5px;font-weight:700;border:1px solid;border-radius:4px;padding:0 5px;white-space:nowrap;flex:none}
.rt-ap-result{padding:7px 10px 3px;border-left:4px solid transparent}
.rt-ap-result-head{display:flex;align-items:center;gap:8px;margin-bottom:5px;flex-wrap:wrap}
.rt-ap-pts{font-family:ui-monospace,Menlo,monospace;font-size:11.5px;font-weight:700;color:#065f46;background:#a7f3d0;
  border:1px solid #10b98155;border-radius:10px;padding:0 7px;white-space:nowrap}
.rt-ap-pts.off{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);border-color:var(--dsw-alias-border-l1)}
/* 按服务封顶/自建而不计分的命中：分值标灰（+0），避免看着像又加了分 */
.rt-ap-pts.uncounted{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);border-color:var(--dsw-alias-border-l1)}
.rt-ap-nth{font-size:10.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.rt-ap-hit{border:1px solid var(--dsw-alias-border-l1);border-left:3px solid #10b981;border-radius:6px;
  padding:6px 9px;margin-bottom:5px;background:var(--dsw-alias-bg-layer-2);cursor:pointer;outline:none}
.rt-ap-hit:hover{border-color:var(--dsw-alias-border-l2)}
.rt-ap-hit:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.rt-ap-hit.overflow{border-left-color:#94a3b8;opacity:.75}
.rt-ap-hit-head{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.rt-ap-hit-name{font-weight:600;font-size:12.5px}
.rt-ap-hit-target{font-family:ui-monospace,Menlo,monospace;font-size:11px;color:var(--dsw-alias-label-secondary);
  margin-left:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:46%}
.rt-ap-act{font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:3px}
.rt-ap-act.inferred{font-style:italic;opacity:.75}
.rt-ap-none{font-size:11.5px;color:var(--dsw-alias-label-secondary);padding:2px 0 4px}
.rt-ap-trans{display:flex;align-items:center;gap:7px;padding:2px 0 2px 14px}
.rt-ap-trans-t{font-size:11px;color:var(--dsw-alias-label-secondary)}
/* 横向路径图 */
.rt-ap-h{display:flex;align-items:stretch;padding:10px 12px 14px;overflow-x:auto;flex:1;min-height:0}
.rt-ap-col{display:flex;align-items:stretch;flex:none}
.rt-ap-col-arrow{align-self:center;color:var(--dsw-alias-border-l2);padding:0 6px;font-size:12px;flex:none}
.rt-hcol{width:228px;display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l1);
  border-top:3px solid #64748b;border-radius:7px;background:var(--dsw-alias-bg-layer-1);overflow:hidden}
.rt-hcol-goal{font-size:11px;color:var(--dsw-alias-label-secondary);padding:5px 8px;line-height:1.45;
  border-bottom:1px solid var(--dsw-alias-border-l1);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.rt-hcol-body{padding:6px 8px;flex:1;min-height:0;overflow:auto}
.rt-hcol-hit{display:flex;align-items:center;gap:5px;font-size:11px;margin-bottom:3px}
.rt-hcol-hit.off{opacity:.6}
.rt-hcol-pts{font-family:ui-monospace,Menlo,monospace;font-size:10.5px;font-weight:700;color:#065f46;background:#a7f3d0;
  border-radius:7px;padding:0 5px;flex:none}
.rt-hcol-hit.off .rt-hcol-pts{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2)}
.rt-hcol-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rt-hcol-none{font-size:11px;color:var(--dsw-alias-label-secondary)}
.rt-hcol-secs{display:flex;flex-wrap:wrap;gap:3px;margin-top:6px}
.rt-hcol-sec{font-size:10px;color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l1);
  border-radius:4px;padding:0 4px}
.rt-hcol-attck{font-family:ui-monospace,Menlo,monospace;font-size:9.5px;color:var(--dsw-alias-label-secondary);
  padding:4px 8px;border-top:1px solid var(--dsw-alias-border-l1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rt-ap-cum{font-size:11px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.rt-ap-sub{font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);margin:6px 0 3px}
.rt-ap-assets,.rt-ap-tunnels{display:flex;flex-direction:column;gap:3px}
.rt-ap-asset{display:flex;align-items:center;gap:6px;font-size:11.5px;padding:3px 6px;border-radius:5px;
  background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1)}
.rt-ap-tunnel{display:flex;align-items:center;gap:6px;font-size:11.5px;padding:4px 7px;border-radius:5px;
  background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-left:3px solid #f59e0b}
.rt-hcol-sub{font-size:10.5px;color:var(--dsw-alias-label-secondary);margin-bottom:2px;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:flex;gap:5px;align-items:center}
.rt-hcol-sub.off{opacity:.6}
.rt-hit-row{display:flex;flex-wrap:wrap;align-items:center;gap:2px 7px;font-size:11.5px;padding:4px 7px;border-radius:5px;
  background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);margin-bottom:3px}
/* 资产与内容都自适应换行：长域名/长口令/长结果一律换行显示，不截断成省略号 */
.rt-hit-asset{font-family:ui-monospace,Menlo,monospace;font-weight:600;flex:0 1 auto;max-width:100%;
  overflow-wrap:anywhere;word-break:break-word}
.rt-hit-txt{flex:1 1 100%;color:var(--dsw-alias-label-primary);line-height:1.55;
  white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}
.rt-hit-txt.none{color:var(--dsw-alias-state-error-primary)}
.rt-hit-row .rt-hit-time{flex:none;margin-left:auto}
/* 自己注册/自建的账号：留痕但不计分，整行压暗 */
.rt-hit-row.self-created{opacity:.72;border-left:3px solid #ef444488}
/* 同一资产同一端口的重复账号/库权限：服务已拿满，不计分（只作留痕） */
.rt-hit-row.service-capped{opacity:.72;border-left:3px solid #f59e0b88}
.rt-hit-row.service-capped .rt-hit-idx{background:#f59e0b}
.rt-rep-group{margin-bottom:14px}
.rt-rep-stage{display:flex;align-items:center;gap:8px;padding:7px 10px;margin-bottom:7px;
  background:var(--dsw-alias-bg-layer-2);border-left:4px solid #64748b;border-radius:6px;
  cursor:pointer;outline:none;user-select:none}
.rt-rep-stage:hover{background:var(--dsw-alias-bg-layer-1)}
.rt-rep-stage:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.rt-rep-no{width:20px;height:20px;border-radius:5px;color:#fff;font-size:11px;font-weight:700;flex:none;
  display:inline-flex;align-items:center;justify-content:center}
.rt-rep-stage-name{font-weight:700;font-size:13px}
.rt-rep-stage-n{font-size:11px;color:var(--dsw-alias-label-secondary)}
/* 折叠后仍要能一眼看到"这一阶段拿了多少分"，所以分数留在头上 */
.rt-rep-pts{font-size:11px;font-weight:600;padding:1px 6px;border-radius:5px;border:1px solid transparent;flex:none}
.rt-rep-body{padding-left:6px}
/* ── 知识库（POC/EXP） ──────────────────────────────────────────── */
.rt-kb-filter{display:flex;align-items:center;gap:7px;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l1)}
/* 知识库归类总览：一行标签，点一下按该类筛选 */
.rt-kb-cats{display:flex;flex-wrap:wrap;gap:6px;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l1)}
/* 知识库分组标题（按归类分组时每组一条） */
.rt-kb-cat{display:flex;align-items:center;gap:7px;padding:7px 10px;background:var(--dsw-alias-bg-layer-2);
  border-bottom:1px solid var(--dsw-alias-border-l1);position:sticky;top:0;z-index:1}
.rt-kb-cat-name{font-weight:600;font-size:12.5px}
/* 技能可用性徽章（技能库页签） */
.rt-avail{display:inline-block;padding:0 5px;border-radius:4px;font-size:10.5px;white-space:nowrap;
  border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary)}
.rt-avail-available{color:#10b981;border-color:#10b98155;background:#10b9811a}
.rt-avail-broken{color:#ef4444;border-color:#ef444455;background:#ef44441a}
.rt-avail-unknown{color:#94a3b8;border-color:#94a3b855;background:#94a3b81a}
/* 版本 / 更新弹窗 */
.rt-modal{position:fixed;inset:0;z-index:200;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center}
.rt-modal-box{width:min(560px,92vw);max-height:80vh;overflow:auto;background:var(--dsw-alias-bg-layer-1);
  border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:14px 16px;font-size:12.5px;line-height:1.7;
  box-shadow:0 18px 48px rgba(0,0,0,.35);color:var(--dsw-alias-label-primary)}
.rt-modal-box .rt-kv b{min-width:76px}
.rt-kb-check{display:flex;align-items:center;gap:5px;font-size:11.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap;cursor:pointer}
.rt-kb{border:1px solid var(--dsw-alias-border-l1);border-radius:7px;margin:0 0 8px;overflow:hidden;
  background:var(--dsw-alias-bg-layer-2)}
.rt-kb.open{border-color:var(--dsw-alias-brand-primary)}
.rt-kb-head{display:flex;align-items:center;gap:7px;padding:7px 9px;cursor:pointer;outline:none;flex-wrap:wrap}
.rt-kb-head:hover{background:var(--dsw-alias-bg-layer-1)}
.rt-kb-head:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.rt-kb-title{font-weight:600;font-size:12.5px;overflow-wrap:anywhere}
.rt-kb-kind{font-size:10px;font-weight:700;letter-spacing:.4px;padding:1px 5px;border-radius:4px;
  color:#fff;background:#64748b;flex:none}
.rt-kb-kind.k-exp{background:#ef4444}
.rt-kb-kind.k-poc{background:#f59e0b}
.rt-kb-kind.k-template{background:#8b5cf6}
.rt-kb-kind.k-script{background:#0ea5e9}
.rt-kb-kind.k-payload{background:#10b981}
.rt-kb-sub{font-size:11px;color:var(--dsw-alias-label-secondary);padding:0 9px 7px;overflow-wrap:anywhere}
.rt-kb-body{padding:0 9px 9px}
.rt-kb-actions{display:flex;gap:6px;margin:7px 0}
.rt-kb-body .rt-kv span{overflow-wrap:anywhere;word-break:break-word}
/* 本机 nuclei 模板命中：路径要能完整看到（复制成命令直接跑） */
.rt-kb-tpl{margin-top:12px;border-top:1px dashed var(--dsw-alias-border-l1);padding-top:8px}
.rt-kb-tpl-row{display:flex;align-items:center;gap:7px;font-size:11.5px;padding:3px 7px;border-radius:5px;
  background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);margin-bottom:3px}
.rt-kb-tpl-path{flex:0 1 auto;font-weight:600;overflow-wrap:anywhere}
.rt-kb-tpl-name{flex:1 1 auto;min-width:0;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.rt-md{flex:1;overflow:auto;margin:0;padding:14px 16px;font-family:ui-monospace,Menlo,monospace;font-size:12.5px;
  line-height:1.65;white-space:pre-wrap;word-break:break-word;background:var(--dsw-alias-bg-base)}
/* ── Markdown 渲染视图：技能正文 / .md 攻击文件 / 行内强调 ─────────────────────
   面板里的提示、技能文档、模型回报本身就是 Markdown；之前当纯文本渲染会把
   星号粗体、反引号代码、井号标题直接露出来。.rt-markdown 是块级视图，
   .rt-inline-code 是行内代码。 */
.rt-markdown{flex:1;overflow:auto;padding:12px 14px;font-size:12.5px;line-height:1.7;
  background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);word-break:break-word}
.rt-markdown>:first-child{margin-top:0}
.rt-markdown>:last-child{margin-bottom:0}
.rt-markdown h1,.rt-markdown h2,.rt-markdown h3,.rt-markdown h4,.rt-markdown h5,.rt-markdown h6{
  margin:12px 0 6px;font-weight:600;line-height:1.35}
.rt-markdown h1{font-size:16px}
.rt-markdown h2{font-size:14px}
.rt-markdown h3{font-size:13px}
.rt-markdown h4,.rt-markdown h5,.rt-markdown h6{font-size:12.5px}
.rt-markdown p{margin:0 0 8px;white-space:pre-wrap}
.rt-markdown ul,.rt-markdown ol{margin:0 0 8px;padding-left:20px}
.rt-markdown li{margin:2px 0;white-space:pre-wrap}
.rt-markdown li>p{margin:0}
.rt-markdown code,.rt-inline-code{font-family:ui-monospace,Menlo,monospace;font-size:11.5px;
  background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);
  border-radius:4px;padding:0 3px;white-space:pre-wrap;word-break:break-word}
.rt-markdown pre{margin:0 0 9px;padding:8px 10px;overflow:auto;border:1px solid var(--dsw-alias-border-l1);
  border-radius:6px;background:var(--dsw-alias-bg-layer-1);font-family:ui-monospace,Menlo,monospace;
  font-size:11.5px;line-height:1.6;white-space:pre-wrap;word-break:break-word}
.rt-markdown pre code{background:none;border:0;padding:0;font-size:inherit}
.rt-markdown table{border-collapse:collapse;table-layout:fixed;width:100%;margin:0 0 10px;font-size:11.5px}
.rt-markdown th,.rt-markdown td{border:1px solid var(--dsw-alias-border-l1);padding:4px 7px;
  text-align:left;vertical-align:top;word-break:break-word;overflow-wrap:anywhere}
.rt-markdown th{background:var(--dsw-alias-bg-layer-1);font-weight:600}
.rt-markdown blockquote{margin:0 0 9px;padding:4px 10px;border-left:3px solid var(--dsw-alias-border-l1);
  color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1)}
.rt-markdown hr{border:0;border-top:1px solid var(--dsw-alias-border-l1);margin:10px 0}
.rt-markdown strong{font-weight:600}
.rt-weblink{display:block;font-size:11.5px;margin-top:1px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.rt-weblink{display:block;font-size:11.5px;margin-top:1px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* ── 证据截图：得分点里最多 3 张代表图，点开全屏 ─────────────────────────── */
.rt-shots{margin:8px 0 4px;padding:7px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:7px;
  background:var(--dsw-alias-bg-layer-1)}
.rt-shots-head{display:flex;align-items:baseline;gap:8px;font-size:11.5px;margin-bottom:6px}
.rt-shots-n{color:var(--dsw-alias-label-secondary)}
.rt-shot-row{display:flex;gap:8px;flex-wrap:wrap}
.rt-shot{display:flex;flex-direction:column;gap:3px;max-width:220px}
.rt-shot-thumb{border:1px solid var(--dsw-alias-border-l1);border-radius:5px;background:#0b1020;
  object-fit:contain;display:block;width:auto;max-width:216px}
.rt-shot-loading{display:flex;align-items:center;justify-content:center;width:150px;font-size:11px;
  color:var(--dsw-alias-label-secondary)}
.rt-shot-cap{display:flex;align-items:center;gap:5px;font-size:10.5px;overflow-wrap:anywhere}
.rt-shot-label{color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:170px}
.rt-shot-zoom{position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.82);display:flex;flex-direction:column;
  align-items:center;justify-content:center;gap:10px;cursor:zoom-out;padding:18px}
.rt-shot-zoom img{max-width:96vw;max-height:86vh;border-radius:6px;box-shadow:0 18px 48px rgba(0,0,0,.5)}
.rt-shot-zoom-cap{color:#e5e7eb;font-size:12px;text-align:center;max-width:90vw;overflow-wrap:anywhere}
/* 技能库紧凑行：状态 / 名称+一句话 / 来源 */
.rt-skill-row{display:flex;align-items:center;gap:6px;padding:5px 8px;border-bottom:1px solid var(--dsw-alias-border-l1);cursor:pointer;min-width:0}
.rt-skill-row:hover{background:var(--dsw-alias-bg-layer-2)}
.rt-skill-row.on{background:var(--dsw-alias-bg-layer-2);border-left:2px solid var(--dsw-alias-brand-primary)}
.rt-skill-row.broken{background:rgba(245,158,11,.06)}
.rt-skill-main{flex:1;min-width:0}
.rt-skill-name{font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rt-skill-desc{font-size:11px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}


.rt-concl-group{font-size:10.5px;font-weight:600;color:var(--dsw-alias-label-secondary);margin:0 2px 0 4px}
.rt-concl-extra{font-size:11px;color:var(--dsw-alias-label-secondary)}
.rt-concl-extra summary{cursor:pointer;white-space:nowrap}


/* 报告四段式全文：展开即全屏预览，不再挤在侧栏里 */
.rt-rep-full[open]::before{content:'';position:fixed;inset:0;background:rgba(0,0,0,.48);z-index:9997}
.rt-rep-full[open]>.rt-rep-full-body{position:fixed;inset:3vh 3vw;z-index:9998;background:var(--dsw-alias-bg-layer-1);
  border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:12px 16px;overflow:auto;
  box-shadow:0 24px 64px rgba(0,0,0,.4);max-width:none}
.rt-rep-full[open]>.rt-rep-full-body .rt-markdown{max-height:none}
.rt-rep-full-head{display:flex;align-items:center;gap:8px;margin-bottom:8px}

/* ── 态势总览 ───────────────────────────────────────────────────── */
.rt-ov{padding:0;min-height:0}
.rt-ov-head{display:flex;align-items:center;gap:10px;padding:14px 18px 10px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.rt-ov-heading{min-width:0}
.rt-ov-eyebrow{font-size:10px;letter-spacing:.12em;text-transform:uppercase;color:var(--dsw-alias-label-secondary);margin-bottom:2px}
.rt-ov-title-row{display:flex;align-items:center;gap:8px;min-width:0}
.rt-ov-title{font-size:17px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:46vw}
.rt-ov-stage-chip{font-size:10.5px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;padding:2px 8px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.rt-ov-scroll{overflow:auto;padding:14px 18px 20px;flex:1;min-height:0}
.rt-ov-hero{display:grid;grid-template-columns:minmax(210px,250px) minmax(0,1fr);gap:12px}
.rt-ov-score{position:relative;overflow:hidden;border:1px solid var(--dsw-alias-border-l1);border-radius:14px;padding:16px;background:
  linear-gradient(135deg,color-mix(in srgb,var(--dsw-alias-brand-primary) 14%,transparent),transparent 62%),
  var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:3px;min-height:148px}
.rt-ov-score::after{content:'';position:absolute;right:-26px;bottom:-36px;width:120px;height:120px;border-radius:50%;
  border:18px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 10%,transparent);pointer-events:none}
.rt-ov-score-label{font-size:11px;color:var(--dsw-alias-label-secondary);letter-spacing:.06em}
.rt-ov-score-num{font-size:46px;line-height:1.05;font-weight:750;letter-spacing:-1.5px;color:var(--dsw-alias-brand-primary);font-variant-numeric:tabular-nums}
.rt-ov-score-num small{font-size:13px;font-weight:500;margin-left:4px;letter-spacing:0;color:var(--dsw-alias-label-secondary)}
.rt-ov-score-sub{font-size:11.5px;color:var(--dsw-alias-label-secondary);margin-bottom:8px}
.rt-ov-score .rt-btn{align-self:flex-start;margin-top:auto}
.rt-ov-rail{border:1px solid var(--dsw-alias-border-l1);border-radius:14px;padding:12px;background:var(--dsw-alias-bg-layer-1);min-width:0}
.rt-ov-rail-head{font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);margin-bottom:8px}
.rt-ov-stages{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:6px}
.rt-ov-stage{position:relative;min-width:0;padding:9px 8px 8px;border:1px solid var(--dsw-alias-border-l1);border-top:3px solid var(--stage,var(--dsw-alias-border-l1));border-radius:9px;background:var(--dsw-alias-bg-layer-1)}
.rt-ov-stage.on{background:var(--dsw-alias-bg-layer-2);box-shadow:0 0 0 1px color-mix(in srgb,var(--stage,var(--dsw-alias-brand-primary)) 35%,transparent)}
.rt-ov-node{width:22px;height:22px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:10.5px;font-weight:700;color:#fff;background:var(--stage,var(--dsw-alias-label-secondary));opacity:.72;margin-bottom:7px}
.rt-ov-stage.has .rt-ov-node{opacity:1}
.rt-ov-stage.on .rt-ov-node{box-shadow:0 0 0 3px color-mix(in srgb,var(--stage,var(--dsw-alias-brand-primary)) 22%,transparent)}
.rt-ov-stage-name{font-size:11px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-primary)}
.rt-ov-stage-pts{font-size:12.5px;font-weight:700;margin-top:3px;color:var(--stage,var(--dsw-alias-label-primary));font-variant-numeric:tabular-nums}
.rt-ov-stage-cum{font-size:9.5px;color:var(--dsw-alias-label-secondary);margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rt-ov-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:12px}
.rt-ov-card{border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);padding:12px 14px;min-width:0}
.rt-ov-card-wide{grid-column:1/-1}
.rt-ov-card-head{display:flex;align-items:center;gap:8px;margin-bottom:7px}
.rt-ov-card-title{font-size:13px;font-weight:700}
.rt-ov-card-sub{font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.rt-ov-gaps{display:flex;flex-direction:column;gap:1px}
.rt-ov-gap{display:flex;align-items:center;gap:10px;padding:7px 8px;border-radius:8px;cursor:pointer;min-width:0}
.rt-ov-gap:hover{background:var(--dsw-alias-bg-layer-2)}
.rt-ov-rank{width:20px;flex:none;font-size:10px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;letter-spacing:.04em}
.rt-ov-gap-main{flex:1;min-width:0}
.rt-ov-gap-name{font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rt-ov-gap-meta{font-size:10.5px;color:var(--dsw-alias-label-secondary);margin-top:2px;display:flex;align-items:center;gap:6px;min-height:15px}
.rt-ov-bar{height:4px;border-radius:99px;background:var(--dsw-alias-border-l1);overflow:hidden;margin-top:4px}
.rt-ov-bar>div{height:100%;border-radius:99px}
.rt-ov-pts{flex:none;font-size:12.5px;font-weight:700;color:var(--dsw-alias-brand-primary);font-variant-numeric:tabular-nums}
.rt-ov-metric-row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.rt-ov-card:last-child .rt-ov-metric-row{grid-template-columns:repeat(3,minmax(0,1fr))}
.rt-ov-metric{border:1px solid var(--dsw-alias-border-l1);border-radius:9px;padding:8px 9px;background:var(--dsw-alias-bg-layer-2);min-width:0}
.rt-ov-metric-value{font-size:20px;font-weight:700;line-height:1.1;font-variant-numeric:tabular-nums}
.rt-ov-metric-label{font-size:10.5px;color:var(--dsw-alias-label-secondary);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rt-ov-metric-sub{font-size:9.5px;color:var(--dsw-alias-label-secondary);opacity:.8}
.rt-ov-metric-ok .rt-ov-metric-value{color:#10b981}
.rt-ov-metric-warn .rt-ov-metric-value{color:#f59e0b}
.rt-ov-metric-mute .rt-ov-metric-value{color:var(--dsw-alias-label-secondary)}
.rt-ov-entry-list{margin-top:7px}
.rt-ov-entry{display:grid;grid-template-columns:8px 104px 54px minmax(0,1fr);align-items:center;gap:6px;padding:5px 0;border-top:1px solid var(--dsw-alias-border-l1);min-width:0}
.rt-ov-dot{width:6px;height:6px;border-radius:50%;background:#10b981;box-shadow:0 0 0 2px rgba(16,185,129,.16)}
.rt-ov-entry-addr{font-family:ui-monospace,Menlo,monospace;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rt-ov-entry-kind{font-size:9.5px;color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l1);border-radius:999px;padding:1px 5px;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rt-ov-entry-reach{font-size:10px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rt-ov-actions{display:flex;gap:6px;margin-top:8px}
.rt-ov-empty{font-size:11.5px;color:var(--dsw-alias-label-secondary);padding:8px 0}
@media(max-width:980px){.rt-ov-hero{grid-template-columns:1fr}.rt-ov-grid{grid-template-columns:1fr}.rt-ov-card-wide{grid-column:auto}.rt-ov-score{min-height:0}}

/* ══════════════════════════════════════════════════════════════════
   统一视觉层：所有页共用的控制台外观（2026-10-19）
   只调表面，不改布局/交互；颜色全部走 DSH 主题变量。
   ══════════════════════════════════════════════════════════════════ */
.rt-dock,.rt-full{
  background:
    radial-gradient(900px 420px at 100% 0%, color-mix(in srgb,var(--dsw-alias-brand-primary) 7%,transparent), transparent 62%),
    var(--dsw-alias-bg-base);
}
.rt-head{
  padding:11px 14px;
  background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 88%,transparent);
  backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);
}
.rt-title{font-weight:700;letter-spacing:-.01em;font-size:14.5px}
.rt-dot{box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-brand-primary) 18%,transparent)}

/* 一级分区：胶囊；二级页签：底部高亮 */
.rt-tabs-groups{padding:10px 14px 2px;gap:6px}
.rt-tab-group{
  border:1px solid transparent;border-radius:999px;padding:3px 12px;font-size:12px;font-weight:600;transition:background .15s,color .15s,border-color .15s;
}
.rt-tab-group:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.rt-tab-group.on{
  background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base);border-color:var(--dsw-alias-brand-primary);
  box-shadow:0 1px 4px color-mix(in srgb,var(--dsw-alias-brand-primary) 28%,transparent);
}
.rt-tabs-sub{padding:4px 14px 0;gap:2px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 55%,transparent)}
.rt-tab{border-radius:7px 7px 0 0;padding:5px 10px;transition:background .15s,color .15s}
.rt-tab:hover{color:var(--dsw-alias-label-primary);background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 55%,transparent)}
.rt-tab.on{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);box-shadow:inset 0 -2px 0 var(--dsw-alias-brand-primary)}

/* 页面工具栏 */
.rt-toolbar{
  padding:10px 14px;gap:7px;
  background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 82%,transparent);
  border-bottom:1px solid var(--dsw-alias-border-l1);
}
.rt-toolbar>span:first-child{font-size:13.5px;font-weight:700;letter-spacing:-.01em}

/* 按钮 / 输入 */
.rt-btn{
  border-radius:7px;padding:4px 10px;font-weight:500;
  background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 72%,transparent);
  transition:background .15s,border-color .15s,color .15s,box-shadow .15s;
}
.rt-btn:hover{background:var(--dsw-alias-bg-layer-2);border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 45%,var(--dsw-alias-border-l1));color:var(--dsw-alias-label-primary)}
.rt-btn-primary{background:linear-gradient(135deg,var(--dsw-alias-brand-primary),color-mix(in srgb,var(--dsw-alias-brand-primary) 76%,#000));border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base);box-shadow:0 1px 3px color-mix(in srgb,var(--dsw-alias-brand-primary) 28%,transparent)}
.rt-btn-primary:hover{color:var(--dsw-alias-bg-base);filter:brightness(1.06)}
.rt-input{
  border-radius:7px;padding:5px 9px;
  background:color-mix(in srgb,var(--dsw-alias-bg-base) 55%,var(--dsw-alias-bg-layer-2));
  transition:border-color .15s,box-shadow .15s;
}
.rt-input:hover{border-color:var(--dsw-alias-border-l2)}
.rt-input:focus{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-brand-primary) 16%,transparent)}

/* 卡片 / 分栏 */
.rt-card{
  border-radius:12px;padding:12px;
  background:linear-gradient(180deg,color-mix(in srgb,var(--dsw-alias-bg-layer-1) 94%,transparent),var(--dsw-alias-bg-layer-1));
  box-shadow:0 1px 2px rgba(0,0,0,.04),0 8px 24px -18px rgba(0,0,0,.25);
}
.rt-card h4{font-size:12.5px;letter-spacing:-.005em}
.rt-side,.rt-list{background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 32%,transparent);padding:10px}
.rt-seg,.rt-item{border-radius:8px;transition:background .12s,border-color .12s,box-shadow .12s}
.rt-seg:hover,.rt-item:hover{background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 85%,transparent)}
.rt-seg.on,.rt-item.on{
  background:color-mix(in srgb,var(--dsw-alias-brand-primary) 10%,transparent);
  border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 45%,var(--dsw-alias-border-l1));
}

/* 表格 / 列表行 */
.rt-row,.rt-vrow,.rt-score-row{transition:background .12s}
.rt-row:hover,.rt-vrow:hover,.rt-score-row:hover{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 5%,var(--dsw-alias-bg-layer-2))}
.rt-row.head,.rt-vrow.head,.rt-score-row.head{
  background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 78%,var(--dsw-alias-bg-layer-1));
  letter-spacing:.02em;
}
.rt-score-group{
  border-radius:8px;margin:6px 8px 3px;padding:7px 10px;border-top:none;
  background:linear-gradient(90deg,color-mix(in srgb,var(--dsw-alias-brand-primary) 7%,transparent),transparent 72%);
}
.rt-concl{padding:8px 12px;gap:6px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 70%,transparent)}
.rt-concl-i{border-radius:999px;border:1px solid transparent;padding:2px 9px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 58%,transparent);transition:background .12s,border-color .12s}
.rt-concl-i:hover{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}
.rt-concl-i.on{border-color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 11%,transparent)}
.rt-concl-group{border-left:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 35%,transparent);padding-left:7px;margin-left:2px}
.rt-subtabs{padding:8px 12px 0;gap:4px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 55%,transparent)}
.rt-subtab{border-radius:7px 7px 0 0;padding:5px 10px;transition:background .12s,color .12s}
.rt-subtab:hover{color:var(--dsw-alias-label-primary);background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 55%,transparent)}
.rt-subtab.on{background:var(--dsw-alias-bg-layer-2);box-shadow:inset 0 -2px 0 var(--dsw-alias-brand-primary)}

/* 徽章 / 状态 */
.rt-tag{border-radius:999px;padding:1px 7px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 55%,transparent);font-weight:500}
.rt-sev{border-radius:5px;padding:1px 7px;letter-spacing:.01em}
.rt-test,.rt-pri,.rt-avail{border-radius:999px}

/* 空态 / 提示 */
.rt-empty{
  margin:18px auto;max-width:440px;padding:26px 18px;
  border:1px dashed color-mix(in srgb,var(--dsw-alias-border-l2) 75%,transparent);
  border-radius:12px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 35%,transparent);
}
.rt-hint{border-radius:9px;border-style:solid;border-width:1px}

/* 业务卡片 */
.rt-sess,.rt-cred,.rt-rep,.rt-kb{border-radius:10px;box-shadow:0 1px 2px rgba(0,0,0,.035);transition:border-color .12s,box-shadow .12s}
.rt-sess:hover,.rt-cred:hover,.rt-rep:hover,.rt-kb:hover{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 34%,var(--dsw-alias-border-l1));box-shadow:0 2px 8px rgba(0,0,0,.06)}
.rt-kb-head{padding:8px 10px}
.rt-sess{padding:10px 11px}
.rt-cred{padding:7px 9px}

/* 滚动条 */
.rt-dock *::-webkit-scrollbar,.rt-full *::-webkit-scrollbar{width:8px;height:8px}
.rt-dock *::-webkit-scrollbar-thumb,.rt-full *::-webkit-scrollbar-thumb{
  background:color-mix(in srgb,var(--dsw-alias-label-secondary) 32%,transparent);border-radius:99px;border:2px solid transparent;background-clip:padding-box;
}
.rt-dock *::-webkit-scrollbar-thumb:hover,.rt-full *::-webkit-scrollbar-thumb:hover{background:color-mix(in srgb,var(--dsw-alias-label-secondary) 50%,transparent);background-clip:padding-box}
.rt-dock *::-webkit-scrollbar-track,.rt-full *::-webkit-scrollbar-track{background:transparent}

.rt-tabs-groups .rt-tab-group.on{background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base);border-color:var(--dsw-alias-brand-primary)}

/* 全屏内容别只占中间 1400，数据页可用更宽；工具条输入不要无限拉长 */
.rt-full .rt-body{max-width:1600px;padding-left:20px;padding-right:20px}
.rt-toolbar .rt-input{max-width:320px}

/* 态势：当前得分 / 下一步得分 两个可切换卡片 */
.rt-ov-score-tabs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin:4px 0 8px}
.rt-ov-score-tab{display:flex;flex-direction:column;gap:2px;text-align:left;font-family:inherit;color:inherit;cursor:pointer;
  border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:8px 11px;background:var(--dsw-alias-bg-layer-1);transition:background .15s,border-color .15s,box-shadow .15s}
.rt-ov-score-tab:hover{background:var(--dsw-alias-bg-layer-2)}
.rt-ov-score-tab.on{border-color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 8%,var(--dsw-alias-bg-layer-1));box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dsw-alias-brand-primary) 28%,transparent)}
.rt-ov-score-tab-label{font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.rt-ov-score-tab-value{font-size:17px;font-weight:750;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.rt-ov-score-tab-sub{font-size:9.5px;color:var(--dsw-alias-label-secondary)}
.rt-ov-pts-got{color:#10b981}

/* 深色主题下品牌色是近白色：主按钮/选中分区不能再用纯白底+白字。
   改成深色底 + 品牌色文字/描边，既保留选中感，又保证对比度。 */
body[data-ds-dark-theme] .rt-btn-primary,
body[data-ds-dark-theme] .rt-tab-group.on,
body[data-ds-dark-theme] .rt-tabs-groups .rt-tab-group.on{
  background:color-mix(in srgb,var(--dsw-alias-brand-primary) 14%,var(--dsw-alias-bg-layer-2));
  color:var(--dsw-alias-brand-primary);
  border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 42%,var(--dsw-alias-border-l1));
  box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dsw-alias-brand-primary) 10%,transparent);
}
body[data-ds-dark-theme] .rt-btn-primary:hover,
body[data-ds-dark-theme] .rt-tab-group.on:hover,
body[data-ds-dark-theme] .rt-tabs-groups .rt-tab-group.on:hover{
  background:color-mix(in srgb,var(--dsw-alias-brand-primary) 20%,var(--dsw-alias-bg-layer-2));
  color:var(--dsw-alias-brand-primary);
}
body[data-ds-dark-theme] .rt-btn-primary{filter:none}

/* 选中按钮按 color-scheme 切两套对比色：
   浅色=品牌深底+页面底色白字；深色=品牌浅色做文字、深色半透明底，避免纯白底白字。
   light-dark() 依赖元素继承的 color-scheme（DSH 深色主题已设为 dark）。 */
.rt-btn-primary,
.rt-tab-group.on,
.rt-tabs-groups .rt-tab-group.on{
  background:light-dark(var(--dsw-alias-brand-primary),color-mix(in srgb,var(--dsw-alias-brand-primary) 16%,var(--dsw-alias-bg-layer-2)));
  color:light-dark(var(--dsw-alias-bg-base),var(--dsw-alias-brand-primary));
  border-color:light-dark(var(--dsw-alias-brand-primary),color-mix(in srgb,var(--dsw-alias-brand-primary) 42%,var(--dsw-alias-border-l1)));
}
.rt-btn-primary:hover,
.rt-tabs-groups .rt-tab-group.on:hover{
  background:light-dark(var(--dsw-alias-brand-primary),color-mix(in srgb,var(--dsw-alias-brand-primary) 22%,var(--dsw-alias-bg-layer-2)));
  color:light-dark(var(--dsw-alias-bg-base),var(--dsw-alias-brand-primary));
}

/* ── 报告 v2：模板化交付报告 ─────────────────────────────────────────── */
.rt-r2{display:flex;flex-direction:column;min-height:0;height:100%}
.rt-r2-toolbar{flex-wrap:wrap}
.rt-r2-scroll{flex:1;min-height:0;overflow:auto;padding:14px 16px 28px}
.rt-r2-section{margin:0 0 26px}
.rt-r2-h2{font-size:16px;font-weight:700;margin:0 0 10px;padding-bottom:7px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.rt-r2-h3{font-size:13px;font-weight:700;margin:14px 0 7px}
.rt-r2-h4{font-size:12.5px;font-weight:700;margin:12px 0 5px}
.rt-r2-h5{font-size:12px;font-weight:600;margin:10px 0 4px}
.rt-r2-proof-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:10px}
.rt-r2-proof{border:1px solid var(--dsw-alias-border-l1);border-radius:9px;padding:10px 11px;background:var(--dsw-alias-bg-layer-1);min-width:0}
.rt-r2-proof-head{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.rt-r2-proof-line{font-size:12px;margin-top:6px;line-height:1.55;word-break:break-word}
.rt-r2-muted{font-size:11.5px;color:var(--dsw-alias-label-secondary)}
.rt-r2-empty{font-size:12px;color:var(--dsw-alias-label-secondary);padding:7px 0}
.rt-r2-table-wrap{overflow:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;margin:7px 0}
.rt-r2-table{width:100%;border-collapse:collapse;font-size:11.5px;min-width:520px}
.rt-r2-table th,.rt-r2-table td{padding:6px 8px;border-bottom:1px solid var(--dsw-alias-border-l1);text-align:left;vertical-align:top;word-break:break-word}
.rt-r2-table th{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-weight:600;white-space:nowrap}
.rt-r2-table tr:last-child td{border-bottom:0}
.rt-r2-code{border:1px solid var(--dsw-alias-border-l1);border-radius:7px;margin:6px 0;overflow:hidden}
.rt-r2-code-head{display:flex;align-items:center;gap:6px;padding:4px 7px;background:var(--dsw-alias-bg-layer-2);font-size:11px;color:var(--dsw-alias-label-secondary)}
.rt-r2-pre{margin:0;padding:8px;max-height:260px;overflow:auto;white-space:pre-wrap;word-break:break-all;font-size:11px;line-height:1.5;font-family:ui-monospace,Menlo,monospace;background:var(--dsw-alias-bg-base)}
.rt-r2-item{border-left:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 35%,transparent);padding:2px 0 3px 9px;margin:8px 0 10px}
.rt-r2-item-line{font-size:11.5px;line-height:1.6;margin-top:3px;word-break:break-word}
.rt-r2-gap{border:1px dashed var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary);border-radius:5px;padding:5px 7px;margin-top:5px;font-size:11.5px}
.rt-r2-group{border-top:1px dashed var(--dsw-alias-border-l1);padding-top:4px;margin-top:8px}
.rt-r2-asset{margin-left:4px}
@media(max-width:720px){.rt-r2-scroll{padding:10px}.rt-r2-table{min-width:460px}}

/* ── 统一元数据排版（v0.16.0）────────────────────────────────────────────
   四类卡片共用：摘要 3 行 / 分组详情 / 原始内容折叠。
   短字段固定标签列，长值自动换行；不再用点号把异构字段拼成一行。 */
.rt-meta{display:grid;grid-template-columns:76px minmax(0,1fr);gap:4px 10px;margin:5px 0;font-size:12px;align-items:start}
.rt-meta dt{color:var(--dsw-alias-label-secondary);font-weight:600;line-height:1.55;white-space:nowrap}
.rt-meta dd{margin:0;min-width:0;color:var(--dsw-alias-label-primary);line-height:1.55;overflow-wrap:anywhere;word-break:break-word}
.rt-meta dd .rt-tag{margin-right:5px}
.rt-meta-compact{grid-template-columns:64px minmax(0,1fr);font-size:11.5px;gap:3px 8px}
.rt-meta-block{margin:8px 0 0;padding-top:7px;border-top:1px dashed var(--dsw-alias-border-l1)}
.rt-meta-block:first-child{border-top:0;margin-top:2px;padding-top:0}
.rt-meta-title{font-size:11.5px;font-weight:700;color:var(--dsw-alias-label-secondary);letter-spacing:.02em;margin:0 0 4px}
.rt-card-head{display:flex;align-items:flex-start;gap:8px;flex-wrap:wrap}
.rt-card-head-main{display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0;flex:1 1 240px}
.rt-card-actions{display:flex;align-items:center;gap:4px;flex:0 0 auto;margin-left:auto;flex-wrap:wrap}
.rt-clamp{display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;line-height:1.6}
.rt-clamp-1{-webkit-line-clamp:1}.rt-clamp-2{-webkit-line-clamp:2}.rt-clamp-3{-webkit-line-clamp:3}.rt-clamp-4{-webkit-line-clamp:4}.rt-clamp-5{-webkit-line-clamp:5}
.rt-raw{margin:7px 0 0;border:1px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-base);overflow:hidden}
.rt-raw>summary{cursor:pointer;padding:5px 8px;font-size:11.5px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);word-break:break-word}
.rt-raw[open]>summary{border-bottom:1px solid var(--dsw-alias-border-l1)}
.rt-raw-pre{margin:0;padding:8px;max-height:320px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font-size:11px;line-height:1.55;font-family:ui-monospace,Menlo,monospace;color:var(--dsw-alias-label-primary)}
.rt-summary-line{font-size:12px;line-height:1.6;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.rt-summary-muted{font-size:11.5px;color:var(--dsw-alias-label-secondary)}
.rt-hit-card{display:flex;flex-direction:column;gap:5px;padding:8px 9px;border:1px solid var(--dsw-alias-border-l1);border-left:3px solid var(--dsw-alias-border-l2);border-radius:7px;background:var(--dsw-alias-bg-layer-1);margin-bottom:6px}
.rt-hit-card.counted{border-left-color:#10b981}
.rt-hit-card.capped{border-left-color:#f59e0b}
.rt-hit-card.self-created{border-left-color:#ef4444}
.rt-hit-card-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.rt-hit-card-title{font-family:ui-monospace,Menlo,monospace;font-weight:700;font-size:12px;overflow-wrap:anywhere;min-width:0}
.rt-hit-card-points{font-size:12px;font-weight:700;color:#065f46;background:#a7f3d0;border:1px solid #10b98155;border-radius:8px;padding:0 7px;white-space:nowrap}
.rt-hit-card-points.zero{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l1)}
.rt-hit-card-evidence{font-size:12px;line-height:1.6;color:var(--dsw-alias-label-primary);white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}
.rt-hit-card-meta{display:flex;align-items:center;gap:5px 10px;flex-wrap:wrap;font-size:11px;color:var(--dsw-alias-label-secondary)}
.rt-sess-meta{margin-top:7px}
.rt-kb-headline{display:flex;align-items:flex-start;gap:7px;flex-wrap:wrap;padding:8px 10px}
.rt-kb-headline-main{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;flex:1 1 260px}
.rt-kb-title2{font-size:12.5px;font-weight:600;line-height:1.45;min-width:0;overflow-wrap:anywhere}
.rt-kb-summary{padding:0 10px 8px;display:flex;flex-direction:column;gap:3px}
.rt-evidence-card{border:1px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-1);padding:7px 8px;margin:5px 0}
.rt-evidence-card-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11.5px;font-weight:600}
.rt-evidence-card-meta{font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:2px;word-break:break-word}
.rt-http-line{font-family:ui-monospace,Menlo,monospace;font-size:11.5px;line-height:1.6;overflow-wrap:anywhere}
.rt-vuln-summary{display:flex;flex-direction:column;gap:5px;margin-top:2px}
@media(max-width:860px){
  .rt-meta{grid-template-columns:68px minmax(0,1fr)}
  .rt-row{grid-template-columns:132px 62px 92px minmax(0,1fr) minmax(0,.9fr)}
  .rt-kb-headline,.rt-kb-summary{padding-left:8px;padding-right:8px}
}

.rt-muted{color:var(--dsw-alias-label-secondary);font-weight:400}
.rt-asset-stack{display:flex;flex-direction:column;gap:0;min-width:0;line-height:1.35}
.rt-asset-ip{font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rt-asset-domain{font-size:10.5px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.rt-asset-time{font-size:10px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.rt-port-row{display:grid;grid-template-columns:92px 104px minmax(0,1.5fr) auto;gap:8px;align-items:baseline;padding:4px 0;border-bottom:1px dashed var(--dsw-alias-border-l1);font-size:11.5px;line-height:1.5}
.rt-port-row:last-child{border-bottom:0}
.rt-port-num{font-weight:700;white-space:nowrap}
.rt-port-svc{color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.rt-port-url{overflow-wrap:anywhere;word-break:break-word;min-width:0}
.rt-fp-row{display:grid;grid-template-columns:64px minmax(0,1.1fr) minmax(0,1.4fr) auto;gap:8px;align-items:baseline;padding:4px 0;border-bottom:1px dashed var(--dsw-alias-border-l1);font-size:11.5px;line-height:1.5}
.rt-fp-row:last-child{border-bottom:0}
.rt-fp-cat{color:var(--dsw-alias-label-secondary);font-weight:600}
.rt-fp-name{overflow-wrap:anywhere}
.rt-fp-evi{color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.rt-obs-row{display:grid;grid-template-columns:90px minmax(0,1.8fr) minmax(0,1fr) auto;gap:8px;align-items:baseline;padding:4px 0;border-bottom:1px dashed var(--dsw-alias-border-l1);font-size:11.5px;line-height:1.5}
.rt-obs-row:last-child{border-bottom:0}
.rt-obs-attr{color:var(--dsw-alias-label-secondary);font-weight:600;overflow-wrap:anywhere}
.rt-obs-val{overflow-wrap:anywhere;word-break:break-word}
@media(max-width:860px){
  .rt-port-row{grid-template-columns:80px minmax(0,1fr) auto;gap:5px}
  .rt-port-url{grid-column:1/-1}
  .rt-fp-row{grid-template-columns:54px minmax(0,1fr) auto;gap:5px}
  .rt-fp-evi{grid-column:2/-1}
  .rt-obs-row{grid-template-columns:76px minmax(0,1fr) auto;gap:5px}
  .rt-obs-row > .rt-summary-muted{grid-column:2/-1}
}

.rt-gain-list{display:flex;flex-wrap:wrap;gap:5px}
.rt-kb-summary-line{display:flex;flex-wrap:wrap;gap:5px;align-items:center;font-size:11.5px}
.rt-kb-source-line{font-size:11px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.rt-file-main{min-width:0;display:flex;flex-direction:column;gap:1px}
.rt-file-name{font-size:12px;font-weight:600;overflow-wrap:anywhere}
.rt-file-path{font-size:10.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.rt-file-desc{min-width:0;overflow-wrap:anywhere}
.rt-file-preview{min-width:0}
.rt-kb-summary{padding:0 10px 8px;gap:4px}
.rt-kb-headline-main{min-width:0}
.rt-kb-title2{overflow-wrap:anywhere;word-break:break-word}
`    /* ---------------------------------------------------------- 桥接与状态 */
    /** 是否在「全面浏览」独立窗口里（URL hash 标记，复用同一套界面代码）。 */
    const isFullWindow = () => {
      try { return String(window.location.hash || '') === '#redteam-full' } catch { return false }
    }

    /* 桌面客户端没有浏览器标签页：window.open 在 macOS/Windows Electron 里会被主进程拦掉，
       或打开一个没有 DSH boot/session 的外部浏览器窗口。桌面端直接用同窗全屏 overlay；
       Web 端仍优先开新窗口，弹窗被拦时也回退到同窗。 */
    const FULL_REQUEST_EVENT = 'rt-open-full'
    const isDesktopShell = () => {
      try {
        const html = document.documentElement
        return html.hasAttribute('data-windows-titlebar') || html.getAttribute('data-platform') === 'darwin'
      } catch { return false }
    }
    const requestFullInPlace = () => {
      try { window.dispatchEvent(new Event(FULL_REQUEST_EVENT)) } catch { /* 旧浏览器 */ }
    }
    const openFullView = () => {
      if (isDesktopShell()) { requestFullInPlace(); return }
      let win = null
      try { win = window.open(window.location.href.split('#')[0] + '#redteam-full', '_blank') } catch { win = null }
      if (win === null || win === undefined) requestFullInPlace()
    }

    const api = (req) => fetch('/redteam/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(req),
    }).then((res) => res.json())

    /* ── 证据截图：懒加载 + 缓存 + 点击放大 ────────────────────────────────
       图片走 base64（`shotData` op）而不是静态路由：这条桥已经做了同源校验，
       再开一个按文件名读盘的静态入口等于绕开它。缓存按 `靶标:shotId` 存，
       同图在多处出现（得分点 + 报告）只取一次。 */
    const shotCache = new Map()
    const shotLoading = new Map()
    const shotSrc = (eng, id) => shotCache.get(eng + ':' + id) || null
    const loadShot = (eng, id) => {
      const key = eng + ':' + id
      if (shotCache.has(key) || shotLoading.has(key)) return
      const p = api({ op: 'shotData', engagement: eng, id: id }).then((r) => {
        shotCache.set(key, r && r.base64 ? 'data:' + (r.mime || 'image/png') + ';base64,' + r.base64 : '')
        shotLoading.delete(key)
        for (const f of Array.from(subs)) f()
      }).catch(() => { shotLoading.delete(key) })
      shotLoading.set(key, p)
    }
    const SHOT_KIND = { screenshot: "Live screenshot", card: "Record-generated evidence excerpt" }

    /** 单张图：点一下全屏放大（固定定位，不受所在容器限制）。 */
    const ShotImage = ({ eng, shot, height }) => {
      const [zoom, setZoom] = React.useState(false)
      const src = shotSrc(eng, shot.id)
      if (src === null) { loadShot(eng, shot.id); }
      const card = shot.kind === 'card'
      return h('div', { className: 'rt-shot' },
        src === null
          ? h('div', { className: 'rt-shot-thumb rt-shot-loading', style: { height: (height || 96) + 'px' } }, "Loading…")
          : h('img', {
              className: 'rt-shot-thumb', src: src, alt: shot.label || ("Evidence " + shot.id),
              style: { height: (height || 96) + 'px', cursor: 'zoom-in' },
              onClick: () => setZoom(true),
            }),
        h('div', { className: 'rt-shot-cap' },
          h('span', { className: 'rt-tag ' + (card ? 'rt-tag-warn' : 'rt-tag-live'), title: card
            ? "Evidence excerpt generated from today's records, not a live screenshot — also noted in the report"
            : "Live screenshot" }, SHOT_KIND[shot.kind] || shot.kind || "Evidence"),
          h('span', { className: 'rt-shot-label', title: shot.label || shot.note || '' },
            shot.label || shot.target || ('#' + shot.id))),
        zoom
          ? h('div', { className: 'rt-shot-zoom', onClick: () => setZoom(false) },
              h('img', { src: src, alt: shot.label || '' }),
              h('div', { className: 'rt-shot-zoom-cap' }, (shot.label || shot.target || '')
                + (card ? " · Generated from today's records (not a live screenshot)" : '')
                + (shot.captured_at ? " · " + fmt(shot.captured_at) : '')
                + " · Click anywhere to close"))
          : null)
    }

    /** 一个得分点的证据图条：最多 3 张（超过的部分只报数，不铺开）。 */
    const ShotStrip = ({ eng, shots, total, title }) => {
      const list = shots || []
      if (list.length === 0) return null
      return h('div', { className: 'rt-shots' },
        h('div', { className: 'rt-shots-head' },
          h('b', null, title || "Evidence screenshot"),
          h('span', { className: 'rt-shots-n' }, "Show " + list.length + " images"
            + (total && total > list.length ? " (this scoring item has " + total + " images, showing representative)" : ''))),
        h('div', { className: 'rt-shot-row' }, list.map((sh) => h(ShotImage, { key: 'sh' + sh.id, eng: eng, shot: sh }))))
    }

    let ui = { open: true, tab: 'overview' }
    const subs = new Set()
    const setUI = (patch) => {
      ui = Object.assign({}, ui, patch)
      for (const f of Array.from(subs)) f()
    }
    /* 面板宽度 → :root 自定义属性（frame 的 padding-right 依赖它） */
    let dockWidthTag = null
    const setDockWidth = (px) => {
      if (dockWidthTag) dockWidthTag.textContent = ':root{--rt-dock-w:' + px + 'px}'
    }
    const useUI = () => {
      const [, force] = React.useReducer((x) => x + 1, 0)
      React.useEffect(() => {
        const f = () => force()
        subs.add(f)
        return () => { subs.delete(f) }
      }, [])
      return ui
    }

    /* ── 当前会话：面板要跟着会话走 ──────────────────────────────────────
       `shell.overlay` 是根作用域的槽位，拿不到会话；而 RedTeam 的靶标绑定是
       **按根会话隔离**的（见 redteam-tools 的 bindingKeyOf）。唯一可靠的当前会话
       来源是同一插件注册在 `conversation.session.header.utilities` 上的那个开关 ——
       它是 session 作用域，props 里带 sessionId（见 DSH 的 SessionStandardProps）。
       所以由那个组件把 id 写进来，面板订阅它。 */
    let sessionId = null
    let sessionTitle = null
    const sessionSubs = new Set()
    const setSessionId = (id, title) => {
      const next = typeof id === 'string' && id.length > 0 ? id : null
      const nextTitle = typeof title === 'string' && title.length > 0 ? title : null
      const idChanged = next !== sessionId
      const titleChanged = nextTitle !== sessionTitle
      sessionId = next
      sessionTitle = nextTitle
      /* 标题也算"变了"：标题是「绑定表查不到时反查靶标」的唯一输入（见 applySessionBinding），
         会话 id 没变但标题补上了（列表延迟加载就是这种）时，必须再跑一次跟随逻辑。
         真机里这两件事几乎同时到；测试与慢网络下会分开到，漏掉通知就会一直显示错的靶标。 */
      if (!idChanged && !titleChanged) return
      for (const f of Array.from(sessionSubs)) f()
    }
    const useSession = () => {
      const [, force] = React.useReducer((x) => x + 1, 0)
      React.useEffect(() => {
        const f = () => force()
        sessionSubs.add(f)
        return () => { sessionSubs.delete(f) }
      }, [])
      return { id: sessionId, title: sessionTitle }
    }

    /* 本设备记住的「上次用过的靶标」：host 侧绑定表答不出来时用它兜底
       （典型场景：老会话是升级前建的，绑定表里没有它）。 */
    const LAST_ENG_KEY = 'rt-last-engagement'
    const lastEngagement = () => {
      try { return window.localStorage.getItem(LAST_ENG_KEY) || null } catch (e) { return null }
    }
    const rememberEngagement = (id) => {
      try { if (id) window.localStorage.setItem(LAST_ENG_KEY, id) } catch (e) { /* 隐私模式：不记也能用 */ }
    }

    /** 「跟随来源」标签：面板为什么显示这个靶标，一眼可辨（排查时全靠它）。 */
    const FOLLOW_SOURCE = {
      bound: "Storage binding", title: "Session title", last: "Last selection", default: "Default unit",
    }

    /* 当前会话信息（id + 标题）：会话头部的开关是 session 作用域，由它写进来。 */
    const sessionIdOf = (props) => (props && typeof props.sessionId === 'string' && props.sessionId ? props.sessionId : null)
    const sessionTitleOf = (props) => {
      const useSessions = props && props.useSessions
      if (typeof useSessions !== 'function') return null
      try {
        const st = useSessions((s) => s)
        const row = st && st.byId && props.sessionId ? st.byId[props.sessionId] : null
        const title = row && typeof row.displayTitle === 'string' && row.displayTitle ? row.displayTitle : null
        return title && title !== props.sessionId ? title : null
      } catch (e) { return null }
    }

    /* 知识库归类（与 core.js 的 POC_CATEGORIES 一致；面板按它分组） */
    const POC_CAT_NAME = {
      rce: "Remote command execution", deserialization: "Deserialization", 'file-upload': "File upload getshell",
      sqli: "SQL injection", unauthorized: "Unauthorized access", 'auth-bypass': "Auth bypass / IDOR",
      'weak-password': "Weak password / brute force", ssrf: 'SSRF', xxe: 'XXE',
      'path-traversal': "Path traversal / arbitrary file read", 'info-leak': "Information disclosure",
      privesc: "Privilege escalation / lateral movement", tunnel: "Tunnels / proxies", other: "Other",
    }
    const POC_CAT_ORDER = Object.keys(POC_CAT_NAME)
    /* 角色 code → 中文（报告/知识库都要标"谁发现的"） */
    const ROLE_LABEL = {
      plan: "Main session (command)", recon: "Recon", assess: "Asset assessment",
      'vuln-scan': "Vulnerability discovery", exploit: "Exploitation", internal: "Intranet penetration",
    }

    const fmt = (s) => (s ? String(s).replace('T', ' ').slice(0, 16) : '—')
    /** 发现时间在列表里只留「月-日 时:分」：整行宽度紧张，完整时间进悬浮提示 */
    const fmtShort = (s) => {
      const t = String(s || '').replace('T', ' ')
      return t.length >= 16 ? t.slice(5, 16) : (t || '—')
    }
    const provLabel = (p) => (p === 'passive' ? "Passive" : p === 'active' ? "Active" : "Unknown")
    /** 统一元数据表：短字段固定标签列，长值自动换行；四类卡片共用。 */
    const Meta = (props) => {
      const rows = (props.rows || []).filter(Boolean)
      if (!rows.length) return null
      return h('dl', { className: 'rt-meta' + (props.compact ? ' rt-meta-compact' : '') + (props.className ? ' ' + props.className : '') },
        rows.map((row, i) => h(React.Fragment, { key: 'm' + i },
          h('dt', null, row[0]),
          h('dd', null, row.slice(1)))))
    }
    /** 分组块：标题 + 元数据；用于“概览 / 服务 / 溯源”等。 */
    const MetaBlock = (props) => h('section', { className: 'rt-meta-block' },
      props.title ? h('div', { className: 'rt-meta-title' }, props.title) : null,
      props.children || h(Meta, { rows: props.rows, compact: props.compact }))
    /** 默认截断、可展开的文本；不用把换行压平。 */
    const ClampText = (props) => {
      const text = String(props.text === undefined || props.text === null ? '' : props.text)
      if (text.trim() === '') return null
      const lines = props.lines || 3
      return h('div', {
        className: 'rt-clamp rt-clamp-' + lines + (props.className ? ' ' + props.className : ''),
        title: props.title || (text.length > 120 ? text : undefined),
      }, text)
    }
    /** 原始证据/命令：默认折叠，展开后限高滚动，保留所有换行。 */
    const RawFold = (props) => {
      const text = String(props.text === undefined || props.text === null ? '' : props.text)
      if (text.trim() === '') return null
      return h('details', { className: 'rt-raw' + (props.className ? ' ' + props.className : '') },
        h('summary', null, props.label || ("Expand raw content (" + text.length + " chars)")),
        h('pre', { className: 'rt-raw-pre' }, text))
    }
    /** 卡片头：标题/标签与操作按钮分开，长标题换行，按钮不挤进标签行。 */
    const CardHead = (props) => {
      const kids = (Array.isArray(props.children) ? props.children : [props.children])
        .filter((x) => x !== null && x !== undefined && x !== false)
        .map((x, i) => h(React.Fragment, { key: 'ch' + i }, x))
      const acts = (Array.isArray(props.actions) ? props.actions : [props.actions])
        .filter((x) => x !== null && x !== undefined && x !== false)
        .map((x, i) => h(React.Fragment, { key: 'ac' + i }, x))
      return h('div', { className: 'rt-card-head' },
        h('div', { className: 'rt-card-head-main' }, kids),
        acts.length ? h('div', { className: 'rt-card-actions' }, acts) : null)
    }


    /**
     * 给「可点击但不是 <button>」的元素补上键盘可达性，返回可直接展开进 props 的对象。
     *
     * 为什么需要：面板里大量用 div/span 当按钮（表格行、页签、结论条、C 段条目…），
     * 它们鼠标能点、键盘完全够不着 —— 而这类元素此前有 16 处是各写各的，
     * 写法还不一致（有的只有 role、有的漏了 Space 键）。
     * 统一到一个工厂后，新增可点击元素只要 `...clickable(fn, { label })` 就有完整语义。
     *
     * 注意：**不要**用它包真正的 `<button>`（原生按钮自带全部语义）。
     * @param onActivate - 激活回调（鼠标点击 / Enter / Space 都走它）。
     * @param options - `{ label?, expanded? }`：label 进 aria-label，expanded 进 aria-expanded。
     * @returns props 片段：role / tabIndex / onClick / onKeyDown / aria-*
     */
    const clickable = (onActivate, options = {}) => {
      const props = {
        role: 'button',
        tabIndex: 0,
        onClick: onActivate,
        onKeyDown: (e) => {
          /* Enter 与 Space 是按钮的标准激活键；Space 还要阻止页面滚动 */
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onActivate(e)
          }
        },
      }
      if (options.label !== undefined) props['aria-label'] = String(options.label)
      if (options.expanded !== undefined) props['aria-expanded'] = options.expanded ? 'true' : 'false'
      return props
    }

    /**
     * 复制文本到剪贴板，**返回真实的成功与否**。
     *
     * clipboard API 在非安全上下文（http + 非 localhost）、页面失焦、权限被拒时都会
     * 返回被拒绝的 Promise —— 同步 try/catch 抓不到，于是界面会显示"已复制"而剪贴板是空的。
     * 这里 await 真实结果，并在不可用时退回 execCommand('copy')（老浏览器/非安全上下文仍可用）。
     * @param text - 要复制的文本。
     * @returns Promise<boolean>
     */
    const copyText = async (text) => {
      const value = text === undefined || text === null ? '' : String(text)
      if (value === '') return false
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(value)
          return true
        }
      } catch (e) { /* 落到下面的兜底方案 */ }
      /* 兜底：临时 textarea + execCommand —— 非安全上下文里唯一还能用的办法 */
      try {
        const ta = document.createElement('textarea')
        ta.value = value
        ta.setAttribute('readonly', '')
        ta.style.position = 'fixed'
        ta.style.left = '-9999px'
        document.body.appendChild(ta)
        ta.select()
        const okFlag = document.execCommand('copy')
        document.body.removeChild(ta)
        return okFlag === true
      } catch (e) { return false }
    }

    /**
     * 复制并给出**如实**的界面反馈（成功/失败文案统一）。
     * @param text - 要复制的文本。
     * @param label - 成功时提示里显示的名字。
     * @param onResult - 可选回调：`(ok, message) => void`；不传时返回 Promise<boolean>。
     */
    const copyWithFeedback = async (text, label, onResult) => {
      const okFlag = await copyText(text)
      const message = okFlag ? "Copied:" + label : "Copy failed (clipboard not authorized by browser) — please select the text and copy manually"
      if (typeof onResult === 'function') onResult(okFlag, message)
      return okFlag
    }

    function ProvTag(props) {
      if (!props.p) return h('span', { className: 'rt-tag' }, "Unknown")
      return h('span', { className: 'rt-tag rt-tag-' + props.p }, provLabel(props.p))
    }

    const TEST_LABEL = { untested: "Untested", testing: "Testing", tested: "Tested", blocked: "Blocked", abandoned: "Abandoned", no_surface: "No attack surface" }
    const PRI_LABEL = { high: "High", medium: "Medium", low: "Low" }
    const STRENGTH_LABEL = { '强': 'Strong', '中': 'Medium', '弱': 'Weak' }

    /** 资产易打性徽章。 */
    function PriTag(props) {
      if (!props.p) return h('span', { className: 'rt-tag' }, "Not rated")
      return h('span', { className: 'rt-pri rt-pri-' + props.p, title: props.title || '' }, PRI_LABEL[props.p] || props.p)
    }

    /** 资产测试状态徽章。 */
    function TestTag(props) {
      const st = props.s || 'untested'
      return h('span', { className: 'rt-test rt-test-' + st }, TEST_LABEL[st] || st)
    }

    /* ---------------------------------------------------------- 资产测绘 */
    /* ---------------------------------------------------------- 态势总览 */
    /**
     * 操作员打开面板先看这一页：打到哪、下一步打什么、手上有什么入口、哪里卡住。
     * 只做聚合，不替代资产/成果/报告页；所有数字都从现有接口来，不另算一套。
     */
    function OverviewTab(props) {
      const eng = props.engagement
      const snapshot = props.snapshot
      const refreshKey = props.refreshKey || 0
      const onGo = props.onGo || (() => {})
      const [chain, setChain] = React.useState(null)
      const [scores, setScores] = React.useState(null)
      const [sessions, setSessions] = React.useState(null)
      const [agents, setAgents] = React.useState(null)
      const [err, setErr] = React.useState(null)
      const [loading, setLoading] = React.useState(false)
      const [scoreView, setScoreView] = React.useState('current')

      const load = () => {
        if (!eng) return
        setLoading(true); setErr(null)
        Promise.all([
          api({ op: 'scoreChain', engagement: eng }),
          api({ op: 'scores', engagement: eng }),
          api({ op: 'sessions', engagement: eng }),
          api({ op: 'agentsStatus' }),
        ]).then(([c, sc, se, ag]) => {
          setLoading(false)
          if (!c || c.ok === false) { setErr((c && c.error) || "Failed to read situation"); return }
          setChain(c); setScores(sc && sc.ok !== false ? sc : null)
          setSessions(se && se.ok !== false ? se : null); setAgents(ag && ag.ok !== false ? ag : null)
        }, (e) => { setLoading(false); setErr(String((e && e.message) || e)) })
      }
      React.useEffect(load, [eng, refreshKey])

      const stats = (snapshot && snapshot.stats) || {}
      const tests = (snapshot && snapshot.tests) || {}
      const stages = (chain && chain.stages) || []
      const points = (chain && chain.summary && chain.summary.points) || 0
      const current = stages.slice().reverse().find((x) => (x.cumulative || 0) > 0 || (x.points || 0) > 0) || stages[0] || null
      const allTiers = scores
        ? ((scores.items && scores.items.length) ? scores.items : (scores.ruleGroups || []).reduce((a, g) => a.concat(g.tiers || []), []))
        : []
      const tierFull = (p) => p.cap > 0 && (Number(p.cap_used) || 0) >= Number(p.cap)
      const gaps = allTiers.filter((p) => !tierFull(p))
        .sort((a, b) => (Number(b.points) || 0) - (Number(a.points) || 0))
        .slice(0, 5)
      const achievedAll = allTiers.filter((p) => (Array.isArray(p.hits) && p.hits.length > 0)
        || (Number(p.earned) || 0) > 0 || (Number(p.counted) || 0) > 0)
        .sort((a, b) => (Number(b.earned) || Number(b.points) || 0) - (Number(a.earned) || Number(a.points) || 0))
      const achieved = achievedAll.slice(0, 5)
      const shells = (sessions && sessions.webshells) || []
      const tunnels = (sessions && sessions.tunnels) || []
      const onlineShells = shells.filter((x) => x.status === 'online')
      const activeTunnels = tunnels.filter((x) => x.status === 'active' && x.legit === true)
      const used = agents ? agents.used : null
      const max = agents ? agents.max : 3
      const metric = (label, value, sub, tone) => h('div', { className: 'rt-ov-metric' + (tone ? ' rt-ov-metric-' + tone : '') },
        h('div', { className: 'rt-ov-metric-value' }, value),
        h('div', { className: 'rt-ov-metric-label' }, label),
        sub ? h('div', { className: 'rt-ov-metric-sub' }, sub) : null)
      const gapRows = gaps.map((p, i) => {
        const capPct = p.cap > 0 ? Math.min(100, Math.round(((Number(p.cap_used) || 0) / Number(p.cap)) * 100)) : 0
        return h('div', Object.assign({
          key: 'gap' + p.id, className: 'rt-ov-gap',
          title: p.name,
        }, clickable(() => onGo('scores'), { label: "View scoring targets:" + p.name })),
          h('span', { className: 'rt-ov-rank' }, String(i + 1).padStart(2, '0')),
          h('div', { className: 'rt-ov-gap-main' },
            h('div', { className: 'rt-ov-gap-name' }, p.name),
            h('div', { className: 'rt-ov-gap-meta' },
              p.cap > 0
                ? h('span', null, "Rule used " + (p.cap_used || 0) + ' / ' + p.cap + " pts")
                : h('span', { className: 'rt-tag' }, "One-time / per target")),
            p.cap > 0 ? h('div', { className: 'rt-ov-bar' }, h('div', { style: { width: capPct + '%', background: 'var(--dsw-alias-brand-primary)' } })) : null),
          h('span', { className: 'rt-ov-pts' }, '+' + (p.points || 0)))
      })

      const achievedRows = achieved.map((p, i) => {
        const earned = Number(p.earned) || Number(p.points) || 0
        const capPct = p.cap > 0 ? Math.min(100, Math.round(((Number(p.cap_used) || 0) / Number(p.cap)) * 100)) : 0
        return h('div', Object.assign({
          key: 'got' + p.id, className: 'rt-ov-gap', title: p.name,
        }, clickable(() => onGo('scores'), { label: "View scored:" + p.name })),
          h('span', { className: 'rt-ov-rank' }, String(i + 1).padStart(2, '0')),
          h('div', { className: 'rt-ov-gap-main' },
            h('div', { className: 'rt-ov-gap-name' }, p.name),
            h('div', { className: 'rt-ov-gap-meta' },
              h('span', null, "Scored " + earned + " pts"
                + (p.cap > 0 ? " · Rule used " + (p.cap_used || 0) + ' / ' + p.cap : ''))),
            p.cap > 0 ? h('div', { className: 'rt-ov-bar' }, h('div', { style: { width: capPct + '%', background: '#10b981' } })) : null),
          h('span', { className: 'rt-ov-pts rt-ov-pts-got' }, '+' + earned))
      })

      return h('div', { className: 'rt-main rt-ov' },
        h('div', { className: 'rt-ov-head' },
          h('div', { className: 'rt-ov-heading' },
            h('div', { className: 'rt-ov-eyebrow' }, "RED TEAM / SITUATION"),
            h('div', { className: 'rt-ov-title-row' },
              h('span', { className: 'rt-ov-title', title: eng || '' }, eng || "No target selected"),
              current ? h('span', { className: 'rt-ov-stage-chip', style: { borderColor: current.color || 'var(--dsw-alias-border-l1)' }, }, "Current · " + current.name) : null)),
          h('div', { className: 'rt-spacer' }),
          h('button', { className: 'rt-btn', disabled: loading, onClick: load }, loading ? "Refreshing…" : "Refresh")),
        err ? h('div', { className: 'rt-err', style: { margin: '0 16px 8px' } }, err) : null,
        h('div', { className: 'rt-ov-scroll' },
          h('section', { className: 'rt-ov-hero' },
            h('div', { className: 'rt-ov-score' },
              h('div', { className: 'rt-ov-score-label' }, "Cumulative score"),
              h('div', { className: 'rt-ov-score-num' }, String(points), h('small', null, "pts")),
              h('div', { className: 'rt-ov-score-sub' }, current ? "Current phase · " + current.name : "No score records yet"),
              h('button', { className: 'rt-btn', onClick: () => onGo('scores') }, "View score →")),
            h('div', { className: 'rt-ov-rail' },
              h('div', { className: 'rt-ov-rail-head' }, "Four-phase progression"),
              h('div', { className: 'rt-ov-stages' },
                stages.map((x, i) => h('div', {
                  key: 'st' + x.code,
                  className: 'rt-ov-stage' + (current && current.code === x.code ? ' on' : '') + ((x.points || 0) > 0 ? ' has' : ''),
                  style: { '--stage': x.color || 'var(--dsw-alias-brand-primary)' },
                  title: (x.goal || '') + " · This phase " + (x.points || 0) + " pts · cumulative " + (x.cumulative || 0) + " pts",
                },
                  h('div', { className: 'rt-ov-node' }, String(i + 1)),
                  h('div', { className: 'rt-ov-stage-name' }, x.name),
                  h('div', { className: 'rt-ov-stage-pts' }, (x.points || 0) + " pts"),
                  h('div', { className: 'rt-ov-stage-cum' }, "Cumulative " + (x.cumulative || 0))))),
            )),
          h('div', { className: 'rt-ov-grid' },
            h('section', { className: 'rt-ov-card rt-ov-card-wide' },
              h('div', { className: 'rt-ov-card-head' },
                h('span', { className: 'rt-ov-card-title' }, "Score"),
                h('div', { className: 'rt-spacer' }),
                h('button', { className: 'rt-btn', onClick: () => onGo('scores') }, "All scoring items")),
              h('div', { className: 'rt-ov-score-tabs' },
                h('button', {
                  className: 'rt-ov-score-tab' + (scoreView === 'current' ? ' on' : ''),
                  onClick: () => setScoreView('current'),
                },
                  h('span', { className: 'rt-ov-score-tab-label' }, "Current score"),
                  h('span', { className: 'rt-ov-score-tab-value' }, points + " pts"),
                  h('span', { className: 'rt-ov-score-tab-sub' }, "Scored " + achievedAll.length + " items")),
                h('button', {
                  className: 'rt-ov-score-tab' + (scoreView === 'next' ? ' on' : ''),
                  onClick: () => setScoreView('next'),
                },
                  h('span', { className: 'rt-ov-score-tab-label' }, "Next scoring step"),
                  h('span', { className: 'rt-ov-score-tab-value' }, 'Top ' + gaps.length),
                  h('span', { className: 'rt-ov-score-tab-sub' }, "High-value gaps"))),
              scoreView === 'current'
                ? (achievedRows.length
                    ? h('div', { className: 'rt-ov-gaps' }, achievedRows)
                    : h('div', { className: 'rt-ov-empty' }, scores ? "No scored items yet; click \"Next scoring step\" to see gaps." : "Loading…"))
                : (gaps.length
                    ? h('div', { className: 'rt-ov-gaps' }, gapRows)
                    : h('div', { className: 'rt-ov-empty' }, scores ? "No high-value gaps to fill right now." : "Loading…"))),
            h('section', { className: 'rt-ov-card' },
              h('div', { className: 'rt-ov-card-head' },
                h('span', { className: 'rt-ov-card-title' }, "Entry"),
                h('div', { className: 'rt-spacer' }),
                h('button', { className: 'rt-btn', onClick: () => onGo('sessions') }, "Session tunnels")),
              h('div', { className: 'rt-ov-metric-row' },
                metric('WebShell', onlineShells.length + '/' + shells.length, "Online", onlineShells.length ? 'ok' : 'mute'),
                metric("Tunnels", activeTunnels.length + '/' + tunnels.length, "Available", activeTunnels.length ? 'ok' : 'mute')),
              h('div', { className: 'rt-ov-entry-list' },
                activeTunnels.length
                  ? activeTunnels.slice(0, 3).map((t) => {
                      const reach = String(t.reach || "Reachability not specified")
                      return h('div', { key: 't' + t.id, className: 'rt-ov-entry' },
                        h('span', { className: 'rt-ov-dot' }),
                        h('span', { className: 'rt-ov-entry-addr' }, t.listen || '—'),
                        h('span', { className: 'rt-ov-entry-kind' }, t.kind || 'tunnel'),
                        h('span', { className: 'rt-ov-entry-reach', title: reach }, reach))
                    })
                  : h('div', { className: 'rt-ov-empty' }, "No available tunnels"))),
            h('section', { className: 'rt-ov-card' },
              h('div', { className: 'rt-ov-card-head' },
                h('span', { className: 'rt-ov-card-title' }, "Gaps & roster"),
                h('div', { className: 'rt-spacer' }),
                h('span', { className: 'rt-tag' }, "Live")),
              h('div', { className: 'rt-ov-metric-row' },
                metric("Unrated assets", String(tests.untested || 0), "hosts", (tests.untested || 0) > 0 ? 'warn' : 'mute'),
                metric("Service maxed out", String((scores && scores.summary && scores.summary.serviceCappedHits) || 0), "entries", 'mute'),
                metric("Execution agents", used === null ? '—' : used + '/' + max, "Running", used ? 'ok' : 'mute')),
              h('div', { className: 'rt-ov-actions' },
                h('button', { className: 'rt-btn', onClick: () => onGo('assets') }, "Asset mapping"),
                h('button', { className: 'rt-btn', onClick: () => onGo('agents') }, "Agent")))))
      )
    }

    function AssetsTab(props) {
      const eng = props.engagement
      const snapshot = props.snapshot
      const refreshKey = props.refreshKey || 0
      const onRefresh = props.onRefresh
      const [view, setView] = React.useState('next')
      const [cidr, setCidr] = React.useState(null)
      const [q, setQ] = React.useState('')
      const [qApplied, setQApplied] = React.useState('')
      const [service, setService] = React.useState('')
      const [port, setPort] = React.useState('')
      const [prov, setProv] = React.useState('')
      const [testStatus, setTestStatus] = React.useState('')
      const [priority, setPriority] = React.useState('')
      const [scope, setScope] = React.useState('')
      const [assetState, setAssetState] = React.useState('')
      const [sort, setSort] = React.useState('priority')
      const [showFilters, setShowFilters] = React.useState(false)
      const [showAll, setShowAll] = React.useState(null)
      const [state, setState] = React.useState({ loading: false, error: null, total: 0, items: [] })
      const [domains, setDomains] = React.useState(null)
      const [web, setWeb] = React.useState(null)
      const [openId, setOpenId] = React.useState(null)
      const [detail, setDetail] = React.useState(null)
      /* 左侧「外网 C 段 / 内网 C 段」两组各自折叠，状态按靶标记住 */
      const sideCollapse = useCollapse('assets-side:' + eng)
      const seq = React.useRef(0)
      const onData = props.onData

      React.useEffect(() => {
        if (!eng) return
        const my = ++seq.current
        setState((s) => Object.assign({}, s, { loading: true, error: null }))
        api({
          op: 'assets', engagement: eng, cidr: cidr || undefined, q: qApplied || undefined,
          service: service || undefined, port: port || undefined,
          provenance: prov || undefined, test_status: testStatus || undefined,
          priority: priority || undefined, scope: scope || undefined,
          state: assetState || undefined, sort: sort, limit: 400,
        }).then((r) => {
          if (my !== seq.current) return
          if (!r || r.ok === false) {
            setState({ loading: false, error: (r && r.error) || "Query failed", total: 0, items: [] })
            return
          }
          setState({ loading: false, error: null, total: r.total, items: r.items || [] })
          /* C 段/统计可能因本轮采集新增：让外层重新拉一次快照，左侧分类立即更新 */
          if (onData) onData()
        }, (e) => {
          if (my === seq.current) setState({ loading: false, error: String((e && e.message) || e), total: 0, items: [] })
        })
      }, [eng, cidr, qApplied, service, port, prov, testStatus, priority, scope, assetState, sort, refreshKey])

      React.useEffect(() => {
        if (!eng || view !== 'domain') return
        setDomains(null)
        api({ op: 'domains', engagement: eng, cidr: cidr || undefined })
          .then((r) => setDomains((r && r.items) || []), () => setDomains([]))
      }, [eng, view, cidr, refreshKey])

      React.useEffect(() => {
        if (!eng || view !== 'web') return
        setWeb(null)
        api({ op: 'web', engagement: eng, cidr: cidr || undefined })
          .then((r) => setWeb((r && r.items) || []), () => setWeb([]))
      }, [eng, view, cidr, refreshKey])


      const toggleRow = (id) => {
        if (openId === id) { setOpenId(null); setDetail(null); return }
        setOpenId(id)
        setDetail(null)
        api({ op: 'asset', engagement: eng, id: id }).then((r) => {
          if (r && r.ok && r.asset) setDetail(r.asset)
        }, () => {})
      }

      const segs = (snapshot && snapshot.segments) || []

      const sideChildren = []
      sideChildren.push(h('div', Object.assign({
        key: 'all', className: 'rt-seg' + (cidr === null && view !== 'testing' ? ' on' : ''),
      }, clickable(() => { setView('list'); setCidr(null) }, { label: "All C-blocks", expanded: cidr === null && view !== 'testing' })),
        h('div', { className: 'rt-seg-cidr' }, "All C-blocks"),
        h('div', { className: 'rt-seg-meta' }, segs.length + " subnets")))
      /* 「当前测试」与 C 段分组同级：正在跑的扫描/探测是"看资产"的一部分，
         原来单独占一个页签，来回切太远。 */
      sideChildren.push(h('div', Object.assign({
        key: 'testing', className: 'rt-seg' + (view === 'testing' ? ' on' : ''),
        title: "Running scans / probes and progress (auto-refreshes every 5s)",
      }, clickable(() => { setView('testing'); setCidr(null) }, { label: "Currently testing", expanded: view === 'testing' })),
        h('div', { className: 'rt-seg-cidr', style: { display: 'flex', alignItems: 'baseline', gap: 5 } },
          h('span', { className: 'rt-scope rt-scope-testing', title: "Currently testing (neither intranet nor internet)" }, "Test"),
          h('span', { style: { flex: 1 } }, "Currently testing")),
        h('div', { className: 'rt-seg-meta' }, "Running scans and probes")))
      /* 待评估/下一步队列：不混在 45 个 C 段里，直接给操作员一个"现在打哪 10 台"的入口。 */
      sideChildren.push(h('div', Object.assign({
        key: 'next', className: 'rt-seg' + (view === 'next' ? ' on' : ''),
        title: "Sorted by test status + exploitability + port count, top 10 hosts",
      }, clickable(() => { setView('next'); setCidr(null) }, { label: "Next 10 hosts", expanded: view === 'next' })),
        h('div', { className: 'rt-seg-cidr', style: { display: 'flex', alignItems: 'baseline', gap: 5 } },
          h('span', { className: 'rt-scope rt-scope-testing', title: "To-assess / to-test queue" }, "Next"),
          h('span', { style: { flex: 1 } }, "Next 10 hosts")),
        h('div', { className: 'rt-seg-meta' }, "To assess " + ((snapshot && snapshot.tests && snapshot.tests.untested) || 0) + " hosts")))
      /* C 段按内外网分组：先外网（互联网可达，通常是入口）再内网（打进去之后才看得到） */
      const segBlock = (title, list, kind) => {
        /* 外网 / 内网两组各自可折叠（状态按靶标记住），默认展开 */
        /* 默认收起：45 个 C 段不占首屏；组头带数量，点开再看具体段。 */
        const open = sideCollapse.isOpen('scope:' + kind, false)
        const toggle = sideCollapse.toggle('scope:' + kind, false)
        const out = [h('div', {
          key: 'h' + kind, className: 'rt-sidehead rt-sidehead-btn',
          role: 'button', tabIndex: 0, 'aria-expanded': open ? 'true' : 'false',
          title: (open ? "Collapse group" : "Expand group") + " (and switches back to the asset list)",
          /* 组头既折叠也切回资产列表：停在"当前测试"视图时点外网/内网，意图一定是看资产，
             只折叠不切视图会让人以为"点了没反应"。 */
          onClick: () => { setView('list'); toggle() },
          onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setView('list'); toggle(e) } },
        },
          h('span', { className: 'rt-sec-caret' }, open ? '▾' : '▸'),
          h('span', { className: 'rt-scope rt-scope-' + kind }, kind === 'internal' ? "Intranet" : "Internet"),
          h('span', null, title + ' · ' + list.length + " C-blocks"),
          h('span', { className: 'rt-spacer' }),
          h('span', { style: { fontWeight: 400 } }, list.reduce((n, x) => n + (x.assets || 0), 0) + " assets"))]
        if (!open) return out
        for (const s of list) {
          /* 一段一行：只给 C 段 + 资产数（端口数不再占位，归属与存活放进悬浮提示） */
          out.push(h('div', Object.assign({
            key: s.cidr, className: 'rt-seg' + (cidr === s.cidr ? ' on' : ''),
            title: (s.org || "Unknown ownership") + " · Alive " + (s.live || 0) + '/' + (s.assets || 0) + " hosts",
          }, clickable(() => { setView('list'); setCidr(s.cidr) },
            { label: "Filter C-block " + s.cidr, expanded: cidr === s.cidr && view !== 'testing' })),
            h('div', { className: 'rt-seg-cidr', style: { display: 'flex', alignItems: 'baseline', gap: 5 } },
              h('span', { className: 'rt-scope rt-scope-' + kind }, kind === 'internal' ? "Int" : "Ext"),
              h('span', { style: { flex: 1 } }, s.cidr),
              h('span', { className: 'rt-seg-meta', style: { margin: 0, whiteSpace: 'nowrap' } },
                s.assets + " hosts"))))
        }
        return out
      }
      const segExternal = segs.filter((x) => x.scope !== 'internal')
      const segInternal = segs.filter((x) => x.scope === 'internal')
      if (segExternal.length) sideChildren.push(...segBlock("Internet assets", segExternal, 'external'))
      if (segInternal.length) sideChildren.push(...segBlock("Intranet assets", segInternal, 'internal'))
      const side = h('div', { className: 'rt-side' }, sideChildren)

      const toolbar = h('div', { className: 'rt-toolbar' },
        h('input', {
          className: 'rt-input', style: { flex: '1 1 150px' }, placeholder: "Search IP / domain / fingerprint (Enter)",
          value: q, onChange: (e) => setQ(e.target.value),
          onKeyDown: (e) => { if (e.key === 'Enter') setQApplied(q) },
        }),
        h('button', { className: 'rt-btn', onClick: () => setQApplied(q) }, "Search"),
        (() => {
          const active = [service, port, prov, priority, testStatus, scope, assetState].filter(Boolean).length
          return h('button', {
            className: 'rt-btn' + (showFilters || active ? ' rt-btn-primary' : ''),
            title: "More filters: service / port / source / exploitability / test status / internal-external",
            onClick: () => setShowFilters((v) => !v),
          }, "Filter" + (active ? ' (' + active + ')' : ''))
        })(),
        showFilters ? h('input', {
          className: 'rt-input', style: { width: '78px' }, placeholder: "Service",
          value: service, onChange: (e) => setService(e.target.value),
        }) : null,
        showFilters ? h('input', {
          className: 'rt-input', style: { width: '60px' }, placeholder: "Port",
          value: port, onChange: (e) => setPort(e.target.value),
        }) : null,
        showFilters ? h('select', { className: 'rt-input', value: scope, onChange: (e) => setScope(e.target.value) },
          h('option', { value: '' }, "Internal/external: any"),
          h('option', { value: 'external' }, "Internet assets only"),
          h('option', { value: 'internal' }, "Intranet assets only")) : null,
        showFilters ? h('select', { className: 'rt-input', value: prov, onChange: (e) => setProv(e.target.value), title: "Filter by port source (no longer a separate column; visible in details)" },
          h('option', { value: '' }, "Source: any"),
          h('option', { value: 'passive' }, "Passive only"),
          h('option', { value: 'active' }, "Active only")) : null,
        showFilters ? h('select', { className: 'rt-input', value: priority, onChange: (e) => setPriority(e.target.value) },
          h('option', { value: '' }, "Exploitability: any"),
          h('option', { value: 'high' }, "Easy (high)"),
          h('option', { value: 'medium' }, "Moderate (medium)"),
          h('option', { value: 'low' }, "Hard (low)")) : null,
        showFilters ? h('select', { className: 'rt-input', value: testStatus, onChange: (e) => setTestStatus(e.target.value) },
          h('option', { value: '' }, "Test status: any"),
          h('option', { value: 'untested' }, "Untested"),
          h('option', { value: 'testing' }, "Testing"),
          h('option', { value: 'tested' }, "Tested"),
          h('option', { value: 'blocked' }, "Blocked"),
          h('option', { value: 'abandoned' }, "Abandoned"),
          h('option', { value: 'no_surface' }, "No attack surface")) : null,
        h('div', { className: 'rt-spacer' }),
        h('button', { className: 'rt-btn', title: "Re-fetch snapshot and current view data", onClick: () => { if (onRefresh) onRefresh() } }, "Refresh"),
        h('button', { className: 'rt-btn' + (view === 'next' ? ' rt-btn-primary' : ''), title: "Sorted by test status + exploitability + port count, top 10 hosts", onClick: () => setView('next') }, "Next 10 hosts"),
        h('button', { className: 'rt-btn' + (view === 'list' ? ' rt-btn-primary' : ''), onClick: () => setView('list') }, "List"),
        h('button', { className: 'rt-btn' + (view === 'timeline' ? ' rt-btn-primary' : ''), title: "View assets by discovery time (when discovered, how many collected per day)", onClick: () => setView('timeline') }, "Discovered"),
        h('button', { className: 'rt-btn' + (view === 'domain' ? ' rt-btn-primary' : ''), onClick: () => setView('domain') }, "Domains"),
        h('button', { className: 'rt-btn' + (view === 'web' ? ' rt-btn-primary' : ''), onClick: () => setView('web') }, 'Web'))

      /* ── 结论行：一屏看清家底，数字点一下就是筛选 ───────────────────── */
      const tests = (snapshot && snapshot.tests) || {}
      const snapStats = (snapshot && snapshot.stats) || {}
      /* 下一步 10 台：只从待测/测试中里挑，易打性高优先、端口多优先；不猜"未评"的易打性。 */
      const PRIO_RANK = { high: 0, medium: 1, low: 2 }
      const STATUS_RANK = { untested: 0, testing: 1 }
      const nextTargets = state.items
        .filter((a) => a.test_status === 'untested' || a.test_status === 'testing')
        .slice()
        .sort((a, b) => (STATUS_RANK[a.test_status] ?? 9) - (STATUS_RANK[b.test_status] ?? 9)
          || (PRIO_RANK[a.priority] ?? 3) - (PRIO_RANK[b.priority] ?? 3)
          || (b.open_ports || 0) - (a.open_ports || 0))
        .slice(0, 10)
      const displayItems = view === 'next' ? nextTargets : state.items
      const noFilter = !testStatus && !priority && !scope && !prov && !assetState && !cidr
      const conclItem = (key, label, value, active, onClick) => h('span', Object.assign({
        key: key, className: 'rt-concl-i' + (active ? ' on' : ''), title: "Click to filter / click again to clear",
      }, clickable(onClick, { label: "By \"" + label + "\" filter (" + (value || 0) + ")", expanded: active })),
        h('b', null, String(value || 0)), h('span', null, label))
      const toggleTest = (v) => { setTestStatus((cur) => (cur === v ? '' : v)); setAssetState('') }
      const conclusion = h('div', { className: 'rt-concl' },
        conclItem('all', "assets", snapStats.assets, noFilter, () => {
          setTestStatus(''); setPriority(''); setScope(''); setProv(''); setAssetState(''); setCidr(null)
        }),
        conclItem('live', "Alive", snapStats.liveAssets, assetState === 'live', () => { setAssetState((v) => (v === 'live' ? '' : 'live')); setTestStatus('') }),
        conclItem('untested', "To test", tests.untested, testStatus === 'untested', () => toggleTest('untested')),
        conclItem('testing', "Testing", tests.testing, testStatus === 'testing', () => toggleTest('testing')),
        conclItem('tested', "Tested", tests.tested, testStatus === 'tested', () => toggleTest('tested')),
        conclItem('giveup', "Abandon", (tests.abandoned || 0) + (tests.blocked || 0), testStatus === 'abandoned,blocked', () => toggleTest('abandoned,blocked')),
        h('div', { className: 'rt-spacer' }),
        h('select', {
          className: 'rt-input', value: sort, onChange: (e) => setSort(e.target.value),
          title: "List sort order",
        },
          h('option', { value: 'priority' }, "Sort: exploitability first"),
          h('option', { value: 'todo' }, "Sort: to-test first"),
          h('option', { value: 'discovered' }, "Sort: recently discovered first"),
          h('option', { value: 'ports' }, "Sort: most ports first"),
          h('option', { value: 'ip' }, "Sort: by IP")))

      const head = h('div', { className: 'rt-row head' },
        h('span', null, 'IP'), h('span', null, "Easy"), h('span', null, "Test status"),
        h('span', null, "Open ports / services"), h('span', null, "Fingerprint"))

      const rowNodes = []
      for (const it of displayItems) {
        const openPorts = it.ports.filter((p) => p.state === 'open')
        const portText = openPorts.map((p) => p.port + (p.service ? '/' + p.service : '')).join(', ') || '—'
        const fpText = it.fingerprints.map((f) => [f.vendor, f.product, f.version].filter(Boolean).join(' ')).join(' / ') || '—'
        /* 端口最多列 3 个，其余用 +N；主被动来源不再占列，进详情 */
        const shownPorts = openPorts.slice(0, 3).map((p) => p.port + (p.service ? '/' + p.service : '')).join(', ')
        const morePorts = openPorts.length > 3 ? ' +' + (openPorts.length - 3) : ''
        rowNodes.push(h('div', Object.assign({
          key: 'r' + it.id, className: 'rt-row',
        }, clickable(() => toggleRow(it.id), { label: "Expand asset " + it.ip, expanded: openId === it.id })),
          h('span', { className: 'rt-mono', style: { display: 'flex', alignItems: 'baseline', gap: 4, flexWrap: 'wrap' } },
            h('span', {
              className: 'rt-scope rt-scope-' + (it.scope === 'internal' ? 'internal' : 'external'),
            }, it.scope === 'internal' ? "Int" : "Ext"),
            h('span', {
              title: it.state === 'live' ? "Alive" : String(it.state),
              style: {
                width: 7, height: 7, borderRadius: '50%', flex: 'none', marginTop: 4,
                background: it.state === 'live' ? '#10b981' : '#94a3b8',
              },
            }),
            h('span', { className: 'rt-asset-stack', title: it.primary_name || '' },
              h('span', { className: 'rt-mono rt-asset-ip' }, it.ip),
              it.primary_name ? h('span', { className: 'rt-asset-domain' }, it.primary_name) : null,
              h('span', {
                className: 'rt-asset-time',
                title: "Discovered:" + (it.discovered_at ? fmt(it.discovered_at) : "Not recorded")
                  + (it.last_seen ? "\nLast collected:" + fmt(it.last_seen) : ''),
              }, it.discovered_at ? fmtShort(it.discovered_at) : "Discovery time unknown"))),
          h('span', null, h(PriTag, { p: it.priority, title: it.potential || '' })),
          h('span', null, h(TestTag, { s: it.test_status }),
            it.blocked_count ? h('span', { className: 'rt-tag', style: { color: '#ef4444', borderColor: '#ef444455', marginLeft: 4 } }, "Blocked" + it.blocked_count) : null),
          h('span', { title: portText }, (shownPorts || '—') + morePorts),
          h('span', { title: fpText }, fpText.length > 30 ? fpText.slice(0, 30) + '…' : fpText)))

        if (openId !== it.id) continue
        const d = detail && detail.id === it.id ? detail : null
        const portRows = []
        const fpRows = []
        const obsRows = []
        if (d) {
          for (const p of (d.ports || [])) {
            if (p.state !== 'open') continue
            portRows.push(h('div', { key: 'p' + p.port, className: 'rt-port-row' },
              h('span', { className: 'rt-mono rt-port-num' }, p.port + '/' + p.proto),
              h('span', { className: 'rt-port-svc' }, [p.service, p.product, p.version].filter(Boolean).join(' ') || "Unknown service"),
              p.url
                ? h('a', { className: 'rt-link rt-port-url', href: p.url, target: '_blank', rel: 'noreferrer', title: p.url }, p.title || p.url)
                : h('span', { className: 'rt-summary-muted' }, '—'),
              h(ProvTag, { p: p.provenance })))
          }
          for (const f of (d.fingerprints || [])) {
            fpRows.push(h('div', { key: 'f' + (f.product || '') + (f.version || '') + (f.evidence || ''), className: 'rt-fp-row' },
              h('span', { className: 'rt-fp-cat' }, f.category || '—'),
              h('span', { className: 'rt-fp-name' }, [f.vendor, f.product, f.version].filter(Boolean).join(' ') || '—'),
              h('span', { className: 'rt-fp-evi' }, f.evidence || '—'),
              h(ProvTag, { p: f.provenance })))
          }
          for (const o of (d.observations || []).slice(0, 8)) {
            obsRows.push(h('div', { key: 'o' + (o.attr || '') + (o.value || '') + (o.collected_at || ''), className: 'rt-obs-row' },
              h('span', { className: 'rt-obs-attr' }, o.attr || '—'),
              h('span', { className: 'rt-obs-val' }, o.value || '—'),
              h('span', { className: 'rt-summary-muted' }, (o.tool || "Unknown tool") + ' · ' + fmt(o.collected_at)),
              h(ProvTag, { p: o.provenance })))
          }
        }
        /* 详情分三层：3 行必读 → 「展开全部」后才是溯源、原始记录与备注全文 */
        const all = showAll === it.id
        const noteLines = d && d.test_notes ? d.test_notes.split('\n').filter(Boolean) : []
        const inner = d ? h('div', null,
              h(MetaBlock, { title: "Overview", rows: [
                ["Assets", h('span', { className: 'rt-mono' }, d.ip), d.primary_name ? h('span', { className: 'rt-muted' }, ' · ' + d.primary_name) : null],
                ["Range", (d.scope === 'internal' ? "Intranet" : "Internet") + (d.segment_cidr ? ' · ' + d.segment_cidr : '')],
                ["Status", h('span', { className: 'rt-tag rt-tag-' + (d.state === 'live' ? 'live' : 'dead') }, d.state === 'live' ? "Alive" : String(d.state || "Unknown"))],
                ["Assess", h(PriTag, { p: d.priority }), h('span', { className: 'rt-muted' }, ' ' + (d.potential || "Not assessed"))],
                ["Test", h(TestTag, { s: d.test_status }),
                  h('span', { className: 'rt-muted' },
                    ' · ' + (d.test_updated_at ? fmt(d.test_updated_at) : "Never tested")
                    + (d.test_updated_by ? ' · ' + d.test_updated_by : '')
                    + (d.blocked_count ? " · Blocked " + d.blocked_count + " times" : ''))],
                ["Attack surface", d.test_surface || "Not recorded"],
                ["Linked", "Port " + (d.ports || []).filter((x) => x.state === 'open').length
                  + " · Fingerprint " + (d.fingerprints || []).length
                  + " · Collected " + (d.observations || []).length
                  + (d.webshells ? ' · WebShell ' + d.webshells : '')],
              ] }),
              h(MetaBlock, { title: "Service summary", children: portRows.length
                ? h('div', null, portRows.slice(0, all ? portRows.length : 3),
                    !all && portRows.length > 3
                      ? h('div', { className: 'rt-summary-muted' }, "Plus " + (portRows.length - 3) + " open ports, expand all to view")
                      : null)
                : h('div', { className: 'rt-summary-muted' }, "No open ports") }),
              h(MetaBlock, { title: "Fingerprint summary", children: fpRows.length
                ? h('div', null, fpRows.slice(0, all ? fpRows.length : 2),
                    !all && fpRows.length > 2
                      ? h('div', { className: 'rt-summary-muted' }, "Plus " + (fpRows.length - 2) + " fingerprints")
                      : null)
                : h('div', { className: 'rt-summary-muted' }, "No fingerprints yet") }),
              all ? h('div', null,
                h(MetaBlock, { title: "Time & source", rows: [
                  ["Discovered", fmt(d.discovered_at)],
                  ["Last collected", fmt(d.last_seen)],
                  ["First seen in data source", fmt(d.first_seen)],
                  ["Hostname", (d.names || []).map((n) => n.name).join(', ') || '—'],
                  ["Collection stats", "Passive ports " + (d.passive || 0) + " · Active ports " + (d.active || 0)],
                ] }),
                h(MetaBlock, { title: "Assessment basis", rows: [
                  ["Exploitability", (d.priority || "Not assessed") + (d.assessed_at ? ' · ' + fmt(d.assessed_at) : '')],
                  ["Expected", d.potential || '—'],
                  ["Basis", d.assess_reason || '—'],
                ] }),
                h(MetaBlock, { title: "Open ports / services", children: portRows.length ? h('div', null, portRows) : h('div', { className: 'rt-summary-muted' }, '—') }),
                h(MetaBlock, { title: "Fingerprint", children: fpRows.length ? h('div', null, fpRows) : h('div', { className: 'rt-summary-muted' }, '—') }),
                h(MetaBlock, { title: "Collection trace (last 8)", children: obsRows.length ? h('div', null, obsRows) : h('div', { className: 'rt-summary-muted' }, '—') }),
                noteLines.length ? h(MetaBlock, { title: "Test records (" + noteLines.length + " entries)", children: h(RawFold, { label: "Expand test records", text: noteLines.join('\n') }) }) : null
              ) : null,
              h('span', Object.assign({ className: 'rt-more' },
                clickable(() => setShowAll(all ? null : it.id), { label: all ? "Collapse asset details" : "Expand asset details", expanded: all })),
                all ? "Collapse all ▲" : "Expand all (ports · fingerprints · traceability · test records) ▼"))
          : h('div', null, "Loading…")
        rowNodes.push(h('div', {
          key: 'd' + it.id, className: 'rt-row',
          style: { cursor: 'default', gridTemplateColumns: '1fr' },
        }, h('div', { className: 'rt-expand' }, inner)))
      }

      const listPane = h('div', { className: 'rt-table' },
        view === 'next'
          ? h('div', { className: 'rt-section', style: { padding: '8px 10px 4px' } },
              "Next 10 hosts · sorted by test status → exploitability → port count (only untested/testing)")
          : null,
        head, rowNodes,
        !state.loading && !displayItems.length
          ? h('div', { className: 'rt-empty' }, view === 'next' ? "No assets left to test: all have been tested or abandoned." : "No matching assets")
          : null)

      /* 域名维度：域名 → 关联资产 */
      const domainPane = h('div', { className: 'rt-table' },
        domains === null ? h('div', { className: 'rt-empty' }, "Loading…")
          : domains.length
          ? domains.map((g) => h('div', { key: g.domain },
              h('div', { className: 'rt-section', style: { padding: '8px 10px 4px' } },
                h('a', { className: 'rt-link', href: 'http://' + g.domain, target: '_blank', rel: 'noreferrer' }, g.domain),
                h('span', { className: 'rt-tag', style: { marginLeft: 8 } }, g.count + " assets")),
              g.assets.map((a) => h('div', {
                key: String(g.domain) + '\u0000' + a.id + '\u0000' + a.ip, className: 'rt-row',
                style: { gridTemplateColumns: '150px 130px 70px 1fr', cursor: 'pointer' },
                onClick: () => { setView('list'); setQ(''); setQApplied(a.ip) },
              },
                h('span', { className: 'rt-mono' }, a.ip),
                h('span', { className: 'rt-mono' }, a.segment),
                h('span', null, h('span', { className: 'rt-tag rt-tag-' + (a.state === 'live' ? 'live' : 'dead') }, a.state === 'live' ? "Alive" : a.state)),
                h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } }, (a.names || []).join(', '))))))
          : h('div', { className: 'rt-empty' }, cidr ? "No domains in this C-block yet (switch to \"All C-blocks\" to see everything)" : "No domain data yet (domains are written during recon)"))

      /* Web 资产：标题 + 可直接点击的 URL */
      const webPane = h('div', { className: 'rt-table' },
        h('div', { className: 'rt-row head', style: { gridTemplateColumns: '1.6fr 1.2fr 130px 110px' } },
          h('span', null, "URL (clickable)"), h('span', null, "Title"), h('span', null, "Assets"), h('span', null, "Service")),
        (web || []).map((w) => {
          const url = w.url || ('http' + (w.port === 443 || w.port === 8443 || w.port === 9443 ? 's' : '') + '://' + w.ip + (w.port === 80 || w.port === 443 ? '' : ':' + w.port))
          return h('div', {
            key: 'w' + w.port_id, className: 'rt-row',
            style: { gridTemplateColumns: '1.6fr 1.2fr 130px 110px', cursor: 'default' },
          },
            h('a', { className: 'rt-link rt-mono', href: url, target: '_blank', rel: 'noreferrer', title: url }, url),
            h('span', { title: w.title || '' }, w.title || '—'),
            h('span', { className: 'rt-mono' }, w.ip + ' · ' + w.segment_cidr),
            h('span', { style: { fontSize: 11 } }, [w.service, w.product, w.version].filter(Boolean).join(' ')))
        }),
        web === null ? h('div', { className: 'rt-empty' }, "Loading…")
          : (!web.length ? h('div', { className: 'rt-empty' }, cidr ? "No web assets in this C-block yet" : "No web assets yet (URL and title are written after HTTP probing)") : null))


      let pane = listPane
      if (view === 'testing') pane = h(TestingTab, { engagement: eng, refreshKey: refreshKey })
      else if (view === 'domain') pane = domainPane
      else if (view === 'web') pane = webPane
      /* 发现时间视图自带滚动容器，直接放进 rt-main 的 flex 里 */
      else if (view === 'timeline') pane = h(DiscoveryView, { engagement: eng, refreshKey: refreshKey })

      return h('div', { className: 'rt-split' }, side,
        /* 当前测试是独立视图：资产搜索/过滤那一排收起来，免得看的人以为筛的是"测试" */
        h('div', { className: 'rt-main' }, view === 'testing' ? null : toolbar,
          conclusion,
          state.error ? h('div', { className: 'rt-err' }, state.error) : null,
          pane))
    }

    /* ---------------------------------------------------------- 资产发现时间线 */
    /**
     * 资产发现时间线：什么时候发现了什么、哪天收了多少。
     * ⚠️ 这个组件曾在"移除图谱视图"时被连带删掉 —— 删除区间的结束标记选得太宽
     *    （图谱画布的收尾与它挨着），bundle 自检的 "client.js 有资产「发现时间」视图"
     *    因此变红。恢复时把插入点固定成"资产测绘注释块之前"，避免再被别的删除波及。
     */
    function DiscoveryView(props) {
      const eng = props.engagement
      const refreshKey = props.refreshKey || 0
      const [data, setData] = React.useState(null)
      const [err, setErr] = React.useState(null)
      const [day, setDay] = React.useState('')
      React.useEffect(() => {
        if (!eng) return
        setData(null)
        api({ op: 'discoveryTimeline', engagement: eng, limit: 200 })
          .then((r) => { if (!r || r.ok === false) setErr((r && r.error) || "Load failed"); else { setErr(null); setData(r) } },
            (e) => setErr(String((e && e.message) || e)))
      }, [eng, refreshKey])
      if (err) return h('div', { className: 'rt-pane' }, h('div', { className: 'rt-err' }, err))
      if (!data) return h('div', { className: 'rt-empty' }, "Loading…")
      const recent = (data.recent || []).filter((a) => day === '' || String(a.discovered_at || '').slice(0, 10) === day)
      return h('div', { className: 'rt-pane', style: { flex: 1, minHeight: 0 } },
        h('div', { className: 'rt-card' },
          h('h4', null, "Asset discovery timeline"),
          h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } },
            "Total " + ((data.span && data.span.total) || 0) + " hosts · earliest "
            + (data.span && data.span.first ? fmt(data.span.first) : '—')
            + " · Last " + (data.span && data.span.last ? fmt(data.span.last) : '—')
            + " (discovery time = when it first entered the asset DB; repeat collection only refreshes \"last collected\")")),
        (data.days || []).length === 0 ? h('div', { className: 'rt-empty' }, "No assets yet.") : null,
        h('div', { className: 'rt-card' },
          h('h4', null, "Daily stats", day
            ? h('span', Object.assign({ className: 'rt-tag', style: { marginLeft: 6, cursor: 'pointer' } },
                clickable(() => setDay(''), { label: "Clear daily filter:" + day })), "Clear filter:" + day)
            : null),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8 } },
            (data.days || []).map((d) => h('div', Object.assign({
              key: d.day, className: 'rt-seg' + (day === d.day ? ' on' : ''), style: { marginBottom: 0, cursor: 'pointer' },
              title: d.day + ": new " + d.assets + " hosts (intranet " + d.internal + " / internet " + d.external + ")",
            }, clickable(() => setDay(day === d.day ? '' : d.day),
              { label: "Filter " + d.day + " discovered assets", expanded: day === d.day })),
              h('div', { className: 'rt-seg-cidr' }, d.day),
              h('div', { className: 'rt-seg-meta' }, d.assets + " hosts · internal " + d.internal + " / external " + d.external))))),
        h('div', { className: 'rt-card' },
          h('h4', null, day ? day + " discovered assets (" + recent.length + ")" : "Recently discovered assets (" + recent.length + ")"),
          recent.length === 0 ? h('div', { className: 'rt-empty' }, "No new assets on this day.") : null,
          recent.map((a) => h('div', { key: a.id, className: 'rt-kv' },
            h('b', { className: 'rt-mono', style: { minWidth: 110 } },
              h('span', { className: 'rt-scope rt-scope-' + (a.scope === 'internal' ? 'internal' : 'external'), style: { marginRight: 4 } },
                a.scope === 'internal' ? "Int" : "Ext"),
              a.ip),
            h('span', { style: { minWidth: 132, fontSize: 11.5, color: 'var(--dsw-alias-label-secondary)' } },
              a.discovered_at ? fmt(a.discovered_at) : "Time unknown"),
            h('span', { style: { flex: 1 } }, (a.primary_name || '—') + (a.open_ports ? ' · ' + a.open_ports + " ports" : '')),
            h(PriTag, { p: a.priority })))))
    }

    /* ---------------------------------------------------------- 智能体提示词 */
    function PromptsTab(props) {
      const eng = props.engagement
      const refreshKey = props.refreshKey || 0
      const [roles, setRoles] = React.useState([])
      const [active, setActive] = React.useState(null)
      const [draft, setDraft] = React.useState('')
      const [msg, setMsg] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      /* 提示词是 Markdown：默认给渲染预览，避免一打开就满屏 `**` / `##`；
         需要改源文时点「编辑」切到 textarea。 */
      const [preview, setPreview] = React.useState(true)

      React.useEffect(() => {
        if (!eng) return
        api({ op: 'prompts', engagement: eng }).then((r) => {
          if (!r || r.ok === false) { setMsg({ err: (r && r.error) || "Failed to read" }); return }
          setRoles(r.roles || [])
          if (r.roles && r.roles.length) setActive((cur) => cur || r.roles[0].role)
        }, (e) => setMsg({ err: String((e && e.message) || e) }))
      }, [eng, refreshKey])

      React.useEffect(() => {
        const r = roles.find((x) => x.role === active)
        if (r) setDraft(r.content || '')
      }, [active, roles])

      const save = () => {
        setBusy(true)
        setMsg(null)
        api({ op: 'savePrompt', engagement: eng, role: active, content: draft }).then((r) => {
          setBusy(false)
          if (!r || r.ok === false) { setMsg({ err: (r && r.error) || "Save failed" }); return }
          setRoles((list) => list.map((x) => (x.role === active
            ? Object.assign({}, x, { content: draft, updated_at: new Date().toISOString() })
            : x)))
          setMsg({ ok: "Saved" })
        }, (e) => { setBusy(false); setMsg({ err: String((e && e.message) || e) }) })
      }

      /* 老靶标的提示词是旧版模板；这里可以把当前角色（或全部）恢复成内置最新版 */
      const reset = (all) => {
        setBusy(true); setMsg(null)
        api({ op: 'resetPrompts', engagement: eng, role: all ? undefined : active }).then((r) => {
          setBusy(false)
          if (!r || r.ok === false) { setMsg({ err: (r && r.error) || "Restore failed" }); return }
          setMsg({ ok: "Restored built-in default:" + (r.reset || []).join(", ") })
          api({ op: 'prompts', engagement: eng }).then((rr) => {
            if (rr && rr.ok) {
              setRoles(rr.roles || [])
              const cur2 = (rr.roles || []).find((x) => x.role === active)
              if (cur2) setDraft(cur2.content || '')
            }
          }, () => {})
        }, (e) => { setBusy(false); setMsg({ err: String((e && e.message) || e) }) })
      }

      const cur = roles.find((x) => x.role === active)
      const items = roles.map((r) => h('div', Object.assign({
        key: r.role, className: 'rt-item' + (active === r.role ? ' on' : ''),
      }, clickable(() => { setActive(r.role); setMsg(null) },
        { label: "View \"" + r.title + "\" prompt", expanded: active === r.role })),
        h('div', { className: 'rt-item-name' }, r.title),
        h('div', { className: 'rt-item-desc' }, (r.stale ? "Legacy · " : '') + ((r.content || '').replace(/[#*`]/g, '').slice(0, 60) || "(empty)"))))

      return h('div', { className: 'rt-split' },
        h('div', { className: 'rt-list' }, items),
        h('div', { className: 'rt-main' },
          h('div', { className: 'rt-toolbar' },
            h('span', { style: { fontWeight: 600 } }, cur ? cur.title : "Prompts"),
            h('span', { className: 'rt-tag' }, "Update " + fmt(cur && cur.updated_at)),
            cur && cur.stale ? h('span', { className: 'rt-tag rt-tag-active' }, "Legacy prompt") : null,
            h('div', { className: 'rt-spacer' }),
            h('button', {
              className: 'rt-btn', disabled: busy,
              title: preview ? "Switch to Markdown source editing" : "Preview the rendered prompt",
              onClick: () => setPreview((v) => !v),
            }, preview ? "Edit" : "Preview"),
            h('button', {
              className: 'rt-btn', disabled: busy || !active, title: "Restore the current role to the latest built-in prompt",
              onClick: () => reset(false),
            }, "Restore default as current"),
            h('button', {
              className: 'rt-btn', disabled: busy, title: "Reset all roles to the latest built-in prompts",
              onClick: () => reset(true),
            }, "Reset all to default"),
            h('button', { className: 'rt-btn rt-btn-primary', disabled: busy || !active, onClick: save }, busy ? "Saving…" : "Save")),
          msg ? h('div', { className: msg.err ? 'rt-err' : 'rt-foot' }, msg.err || msg.ok) : null,
          h('div', { className: 'rt-pane' },
            preview
              ? h(Markdown, {
                  className: 'rt-markdown rt-prompt-preview', text: draft || "(empty)",
                  style: { border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 6, maxHeight: '48vh' },
                })
              : h('textarea', {
                  className: 'rt-textarea', value: draft, spellCheck: false,
                  onChange: (e) => setDraft(e.target.value),
                  placeholder: "This role's system prompt (Markdown)",
                }),
            h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', marginTop: 6 } },
              preview
                ? (cur && cur.planner
                    ? "The main session actually uses the persona in the preset; the plan text here is only a persona reference and is not auto-injected."
                    : "This is a rendered preview. Click \"Edit\" to modify the Markdown source; saving writes to agents/" + (active || 'role') + ".md; when the main session dispatches work, read it with redteam_role_prompt and write it into the subtask description.")
                : (cur && cur.planner
                    ? "Editing the main session reference text; it does not automatically enter the system prompt (the main session uses the preset persona)."
                    : "Editing the Markdown source. Click \"Preview\" to see the rendered result; saving writes to agents/" + (active || 'role') + ".md; when the main session dispatches work, read it with redteam_role_prompt and write it into the subtask description.")))))
    }

    /* ---------------------------------------------------------- 技能库（DSH 原生） */
    function SkillsTab(props) {
      const refreshKey = props.refreshKey || 0
      const [items, setItems] = React.useState([])
      const [meta, setMeta] = React.useState({})
      const [err, setErr] = React.useState(null)
      const [q, setQ] = React.useState('')
      const [cat, setCat] = React.useState('')
      const [redteamOnly, setRedteamOnly] = React.useState(true)
      const [srcOnly, setSrcOnly] = React.useState(false)
      const [active, setActive] = React.useState(null)
      const [detail, setDetail] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [brokenOnly, setBrokenOnly] = React.useState(false)

      /* refresh=true 跳过后端 30 秒可用性缓存（技能正文/环境变量可能刚改过） */
      const load = (force) => {
        setBusy(true)
        api({ op: 'skillCatalog', refresh: force === true }).then((r) => {
          setBusy(false)
          if (!r || r.ok === false) { setErr((r && r.error) || "Failed to read"); return }
          setErr(null)
          setMeta(r || {})
          setItems(r.items || [])
        }, (e) => { setBusy(false); setErr(String((e && e.message) || e)) })
      }
      React.useEffect(load, [refreshKey])

      const open = (name) => {
        if (active === name) { setActive(null); setDetail(null); return }
        setActive(name)
        setDetail(null)
        api({ op: 'skillRead', name: name }).then((r) => {
          if (r && r.ok) setDetail(r)
          else setErr((r && r.error) || "Failed to read")
        }, (e) => setErr(String((e && e.message) || e)))
      }

      const needle = q.trim().toLowerCase()
      /* 只把"有分类"的红队技能算进红队视图；DSH 自带的通用技能（未分类）默认不混进来。 */
      const redteamCount = items.filter((s) => (s.category || "Uncategorized") !== "Uncategorized").length
      const scoped = redteamOnly ? items.filter((s) => (s.category || "Uncategorized") !== "Uncategorized") : items
      const cats = Array.from(new Set(scoped.map((s) => s.category || "Uncategorized")))
      const effectiveCat = cats.includes(cat) ? cat : ''
      let filtered = needle
        ? scoped.filter((s) => (s.name + ' ' + s.description + ' ' + s.whenToUse + ' ' + (s.category || '')).toLowerCase().indexOf(needle) >= 0)
        : scoped
      if (effectiveCat) filtered = filtered.filter((s) => (s.category || "Uncategorized") === effectiveCat)
      if (srcOnly) filtered = filtered.filter((s) => s.fromPlugin === true)
      if (brokenOnly) filtered = filtered.filter((s) => s.availability === 'broken' || s.availability === 'unknown')
      /* 目录聚合：一眼看出"这么多技能是哪来的"（本项目/别的插件/自带根…） */
      const dirs = (meta.byDir || []).filter((d) => d.n > 0).slice(0, 6)
      const availSummary = meta.availability ? meta.availability.summary : null
      const needRestart = err !== null && String(err).indexOf('unknown op') >= 0

      /* 紧凑行：状态 + 名称 + 一句话 + 来源；路径/完整描述/不可用原因放右侧详情。
         技能列表是"选工具"的索引，不是技能说明书。 */
      const listItems = filtered.map((s) => h('div', Object.assign({
        key: s.name,
        className: 'rt-skill-row' + (active === s.name ? ' on' : '') + (s.availability === 'broken' ? ' broken' : ''),
        title: s.name + (s.description ? ' — ' + s.description : ''),
      }, clickable(() => open(s.name), { label: "View skill " + s.name, expanded: active === s.name })),
        h('span', {
          className: 'rt-avail rt-avail-' + (s.availability || 'unknown'),
          title: (s.availability === 'available'
            ? "Available: body loads and all required env vars/local paths/infrastructure are present"
            : (s.issues || []).map((x) => x.detail + (x.fix ? "\n  Fix:" + x.fix : '')).join('\n')
              || (s.problems || []).join('\n') || "Unknown"),
        }, s.availability === 'available' ? "Available" : s.availability === 'broken' ? "Unavailable" : "Unknown"),
        h('div', { className: 'rt-skill-main' },
          h('div', { className: 'rt-skill-name' }, s.name,
            s.modelInvocable === false ? h('span', { className: 'rt-tag', style: { marginLeft: 5 } }, "Manual only") : null),
          h('div', { className: 'rt-skill-desc' }, s.description || " (no description)")),
        h('span', { className: 'rt-tag' }, s.category || "Uncategorized"),
        h('span', { className: 'rt-tag' }, s.fromPlugin ? "Plugin" : "User"),
        (s.problems || []).length > 0 && s.availability !== 'available'
          ? h('span', { className: 'rt-avail rt-avail-broken', title: String((s.issues && s.issues[0] && s.issues[0].detail) || s.problems[0]) }, '!')
          : null))

      return h('div', { className: 'rt-split' },
        h('div', { className: 'rt-list' },
          h('input', {
            className: 'rt-input', style: { width: '100%', marginBottom: 8, boxSizing: 'border-box' },
            placeholder: "Filter skills", value: q, onChange: (e) => setQ(e.target.value),
          }),
          h('select', {
            className: 'rt-input', style: { width: '100%', marginBottom: 8, boxSizing: 'border-box' },
            value: effectiveCat, onChange: (e) => setCat(e.target.value),
          },
            h('option', { value: '' }, "All categories (" + scoped.length + ")"),
            cats.map((c) => h('option', { key: c, value: c },
              c + "(" + scoped.filter((s) => (s.category || "Uncategorized") === c).length + ")"))),
          h('label', { className: 'rt-kb-check', style: { display: 'flex', margin: '0 0 6px' } },
            h('input', { type: 'checkbox', checked: redteamOnly, onChange: (e) => setRedteamOnly(e.target.checked) }),
            "Show only red-team skills (" + redteamCount + ", excluding generic DSH ones)"),
          h('label', { className: 'rt-kb-check', style: { display: 'flex', margin: '0 0 6px' } },
            h('input', { type: 'checkbox', checked: srcOnly, onChange: (e) => setSrcOnly(e.target.checked) }),
            "Show only bundled with this plugin (" + (meta.fromPlugin || 0) + ")"),
          availSummary && (availSummary.broken > 0 || availSummary.unknown > 0)
            ? h('label', {
                className: 'rt-kb-check', style: { display: 'flex', margin: '0 0 8px' },
                title: "Show only unavailable skills (missing key / missing local path / infrastructure still a placeholder) or those whose availability can't be determined",
              },
                h('input', { type: 'checkbox', checked: brokenOnly, onChange: (e) => setBrokenOnly(e.target.checked) }),
                "Show only unavailable/unknown (" + ((availSummary.broken || 0) + (availSummary.unknown || 0)) + ")")
            : null,
          availSummary
            ? h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 6 } },
                h('span', { className: 'rt-avail rt-avail-available' }, "Available " + (availSummary.available || 0)),
                availSummary.broken > 0 ? h('span', { className: 'rt-avail rt-avail-broken' }, "Unavailable " + availSummary.broken) : null,
                availSummary.unknown > 0 ? h('span', { className: 'rt-avail rt-avail-unknown' }, "Unknown " + availSummary.unknown) : null,
                h('span', Object.assign({
                  className: 'rt-tag', style: { cursor: 'pointer' },
                  title: "Just changed a skill body or env var? Click here to bypass the 30s cache and recheck",
                }, clickable(() => load(true), { label: "Recheck skill availability" })), "Recheck availability"))
            : null,
          h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', marginBottom: 6 } },
            "Total " + items.length + " skills · showing " + filtered.length + " · from " + ((meta.byDir || []).length) + " directories",
            items.length > 100 ? h('div', { style: { marginTop: 3 } },
              " (skills mostly come from roots registered by other plugins or your own skill directory; this plugin only bundles " + (meta.fromPlugin || 0) + ")") : null),
          listItems),
        h('div', { className: 'rt-main' },
          h('div', { className: 'rt-toolbar' },
            h('span', { style: { fontWeight: 600 } }, detail ? detail.name : "Skills"),
            h('div', { className: 'rt-spacer' }),
            h('button', { className: 'rt-btn', disabled: busy, onClick: () => load(true) }, busy ? "Refreshing…" : "Refresh")),
          err
            ? (needRestart
                ? h('div', { className: 'rt-empty' }, "The host code for this module has been updated; restart dsh web once for it to take effect")
                : h('div', { className: 'rt-err' }, err))
            : null,
          detail
            ? h('div', { className: 'rt-pane' },
                h('div', { className: 'rt-kv' }, h('b', null, "Description"), h('span', null, detail.description || '—')),
                h('div', { className: 'rt-kv' }, h('b', null, "Category"), h('span', null, detail.category || "Uncategorized")),
                h('div', { className: 'rt-kv' }, h('b', null, "When to use"), h('span', null, detail.whenToUse || '—')),
                h('div', { className: 'rt-kv' }, h('b', null, "Source"), h('span', null, (detail.provider || '—') + ' / ' + (detail.source || '—'))),
                (() => {
                  const s2 = items.find((x) => x.name === detail.name)
                  if (!s2) return null
                  const avail = s2.availability || 'unknown'
                  return h('div', null,
                    h('div', { className: 'rt-kv' }, h('b', null, "Availability"),
                      h('span', { className: 'rt-avail rt-avail-' + avail },
                        avail === 'available' ? "Available" : avail === 'broken' ? "Unavailable" : "Unknown (body unreadable)")),
                    (s2.issues || []).length > 0
                      ? h('div', { className: 'rt-kv' }, h('b', null, "Reason unavailable"),
                          h('span', null, s2.issues.map((x, i) => h('div', { key: 'i' + i, style: { marginBottom: 6 } },
                            h('div', null, '· ' + x.detail),
                            x.fix
                              ? h('div', { style: { marginLeft: 14, color: 'var(--dsw-alias-label-secondary)' } }, "Fix:" + x.fix)
                              : null))))
                      : (s2.problems || []).length > 0
                        ? h('div', { className: 'rt-kv' }, h('b', null, "Reason unavailable"),
                            h('span', null, s2.problems.map((x, i) => h('div', { key: 'p' + i }, '· ' + x))))
                        : null,
                    (s2.needs_user || []).length > 0
                      ? h('div', { className: 'rt-kv' }, h('b', null, "You need to provide"),
                          h('span', { style: { color: 'var(--dsw-alias-state-warn-primary, #f59e0b)' } },
                            s2.needs_user.map((x, i) => h('div', { key: 'n' + i }, '· ' + x))))
                      : null)
                })(),
                detail.path ? h('div', { className: 'rt-kv' }, h('b', null, "File"), h('span', { className: 'rt-mono', style: { wordBreak: 'break-all' } }, detail.path)) : null,
                h(Markdown, {
                  className: 'rt-markdown rt-md-view', text: detail.content || "(empty)",
                  style: { border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 6, maxHeight: '52vh' },
                }))
            : h('div', { className: 'rt-pane' },
                h('div', { className: 'rt-kv' }, h('b', null, "Skills"),
                  h('span', null, "Total " + items.length
                    + (availSummary ? " · Available " + (availSummary.available || 0)
                      + " / unavailable " + (availSummary.broken || 0)
                      + " / unknown " + (availSummary.unknown || 0) : ''))),
                h('div', { className: 'rt-foot', style: { marginBottom: 8 } },
                  "Select a skill on the left to view its body, when to use it, why it's unavailable, and how to fix it."),
                meta.availability && (meta.availability.broken || []).length > 0
                  ? h('div', { className: 'rt-hint' },
                      h('div', { style: { fontWeight: 600, marginBottom: 4 } }, "Skills that can't run right now:"),
                      meta.availability.broken.slice(0, 12).map((b) => h('div', { key: b.name },
                        '· ' + b.name + ' — '
                        + String((b.issues && b.issues[0] && b.issues[0].detail) || (b.problems && b.problems[0]) || "Unknown")
                        + (b.issues && b.issues[0] && b.issues[0].fix ? "(" + b.issues[0].fix + ")" : ''))))
                  : h('div', { className: 'rt-empty' }, "No unavailable skills; select a skill on the left to view its body.")))
      )
    }

    /* ---------------------------------------------------------- 漏洞战果 */
    const SEV_LABEL = { critical: "Critical", high: "High", medium: "Medium", low: "Low", info: "Info" }
    const STATUS_LABEL = { candidate: "To verify", confirmed: "Confirmed", 'false-positive': "False positive", exploited: "Exploited", fixed: "Fixed" }
    const sevClass = (s) => 'rt-sev rt-sev-' + (SEV_LABEL[s] ? s : 'info')


    /** 目标归并：按「scheme://host:port」聚合，避免带路径的 URL 把分组打散。 */
    function targetKeyOf(v) {
      const t = String(v.target || '').trim()
      if (t !== '') {
        const url = /^([a-z][a-z0-9+.-]*:\/\/[^/?#\s]+)/i.exec(t)
        if (url) return url[1]
        const head = /^([^\s/?#]+)/.exec(t)
        if (head) return head[1]
        return t
      }
      return v.asset_ip || "(no target specified)"
    }

    /* ---------------------------------------------------------- 证据渲染 */
    /** 把一段原始 HTTP 报文按「请求行/状态行 + 头 + 体」着色，便于人眼扫读。 */
    function HttpBlock(props) {
      const text = String(props.text || '')
      if (!text) return null
      const lines = text.split(/\r?\n/)
      const nodes = lines.map((ln, i) => {
        let cls = null
        if (i === 0 && /^(GET|POST|PUT|DELETE|HEAD|OPTIONS|PATCH|TRACE)\s/.test(ln)) cls = 'rt-hl-req'
        else if (i === 0 && /^HTTP\//.test(ln)) cls = 'rt-hl-res'
        else if (/^[A-Za-z0-9-]+:/.test(ln)) {
          const name = ln.split(':')[0].toLowerCase()
          if (name === 'host' || name === 'cookie' || name === 'authorization' || name === 'content-type') cls = 'rt-hl-req'
        }
        return h('div', { key: 'l' + i, className: cls || undefined }, ln === '' ? '\u00a0' : ln)
      })
      return h('pre', { className: 'rt-evi-body' + (props.compact ? ' req' : '') }, nodes)
    }

    /** 漏洞详情里的证据区：结构化证据文本 + 该漏洞的原始 HTTP 请求/响应记录。 */
    function detailEvidence(v) {
      const evi = String(v.evidence || '').trim()
      const looksHttp = /^(GET|POST|PUT|DELETE|HEAD|OPTIONS|PATCH|HTTP\/)/m.test(evi) || /\n[A-Za-z-]+: /.test(evi)
      const blocks = []
      if (evi) {
        blocks.push(h('div', { key: 'ev', className: 'rt-evidence-card' },
          h('div', { className: 'rt-evidence-card-head' },
            "Evidence summary",
            h('span', { className: 'rt-tag' }, looksHttp ? "Raw message" : "Text"),
            h('span', { className: 'rt-summary-muted' }, ' · ' + evi.length + " chars"),
            h('div', { className: 'rt-spacer' }),
            h('button', {
              className: 'rt-btn', style: { padding: '0 6px', fontSize: 11 },
              onClick: (e) => { e.stopPropagation(); copyText(evi) },
            }, "Copy full text")),
          h(ClampText, { text: evi, lines: 3, className: 'rt-hit-card-evidence' }),
          h(RawFold, { label: "Expand evidence text (" + evi.length + " chars)", text: evi })))
      }
      const http = v.http_evidence || []
      for (const e of http) {
        const reqLine = String(e.request || '').split(/\r?\n/).find((x) => x.trim() !== '') || ''
        const resLine = String(e.response || '').split(/\r?\n/).find((x) => x.trim() !== '') || ''
        const size = (String(e.request || '').length + String(e.response || '').length)
        blocks.push(h('div', { key: 'h' + e.id, className: 'rt-evidence-card' },
          h('div', { className: 'rt-evidence-card-head' },
            e.label || "HTTP evidence",
            h('span', { className: 'rt-tag' }, (e.method || '') + ' ' + (e.status === null || e.status === undefined ? '' : e.status)),
            h('div', { className: 'rt-spacer' }),
            h('span', { className: 'rt-summary-muted' }, fmt(e.captured_at || e.created_at))),
          h(Meta, { compact: true, rows: [
            ["Request", reqLine ? h('span', { className: 'rt-http-line' }, reqLine) : '—'],
            ["Response", resLine ? h('span', { className: 'rt-http-line' }, resLine) : '—'],
            ["Size", size > 0 ? size + " bytes (request + response)" : "Not recorded"],
          ] }),
          h('details', { className: 'rt-raw' },
            h('summary', null, "Expand request / response (" + size + " bytes)"),
            e.request ? h('div', null,
              h('div', { className: 'rt-evidence-card-meta' }, "▸ Request (paste directly into Burp Repeater)"),
              h(HttpBlock, { text: e.request, compact: true })) : null,
            e.response ? h('div', null,
              h('div', { className: 'rt-evidence-card-meta' }, "▸ Response"),
              h(HttpBlock, { text: e.response })) : null,
            e.note ? h('pre', { className: 'rt-raw-pre', style: { maxHeight: 100 } }, e.note) : null),
          h('div', { style: { marginTop: 5, display: 'flex', gap: 4, flexWrap: 'wrap' } },
            e.request ? h('button', { className: 'rt-btn', style: { padding: '0 6px', fontSize: 10.5 }, onClick: () => copyText(e.request) }, "Copy request") : null,
            e.response ? h('button', { className: 'rt-btn', style: { padding: '0 6px', fontSize: 10.5 }, onClick: () => copyText(e.response) }, "Copy response") : null)))
      }
      if (blocks.length === 0) {
        blocks.push(h('div', { key: 'none', className: 'rt-kv' }, h('b', null, "Evidence"),
          h('span', { style: { color: 'var(--dsw-alias-state-error-primary)' } }, "Missing — unverified/unsupported vulnerabilities are excluded from the report; add redteam_http_evidence_add")))
      }
      return h('div', { key: 'eviwrap' }, blocks)
    }

    /* ---------------------------------------------------------- 凭据 / 访问会话 / 攻击文件（资源） */
    /** 凭据列表：默认掩码，复制走原值；供「凭据与文件」页复用。 */
    function CredentialList(props) {
      const creds = props.items || []
      if (!creds.length) return h('div', { className: 'rt-empty' }, "No credentials yet (after getting a password/key/hash, store it with redteam_credential_add for instant reuse)")
      return h('div', { className: 'rt-pane' }, creds.map((c) => h('div', { key: 'c' + c.id, className: 'rt-cred' },
        h(CardHead, {
          children: [
            h('span', { className: 'rt-cred-host', title: c.host }, (c.username ? c.username + '@' : '') + (c.host || "No host specified")),
            h('span', { className: 'rt-tag rt-tag-passive' }, c.secret_type || 'password'),
            c.privilege ? h('span', { className: 'rt-tag rt-tag-active' }, c.privilege) : null,
          ],
          actions: h('button', {
            className: 'rt-btn', style: { padding: '0 6px', fontSize: 11 },
            onClick: (e) => { e.stopPropagation(); copyText(String(c.secret_value || '')) },
          }, "Copy"),
        }),
        h(SecretText, { value: c.secret_value, className: 'rt-secret', empty: "Plaintext not recorded — fill in secret_value in redteam_credential_add so the panel can display it" }),
        h(Meta, { compact: true, rows: [
          ["Host", h('span', { className: 'rt-mono' }, c.host || '—')],
          ["Username", c.username || '—'],
          ["Type", c.secret_type || 'password'],
          ["Privilege", c.privilege || '—'],
          ["Source", c.source || '—'],
          ["Tool", c.tool || '—'],
          ["Obtained at", c.found_at ? fmt(c.found_at) : '—'],
          ["Discovered roles", c.found_by_agent || '—'],
          ["Credential reference", c.secret_ref ? h('span', { className: 'rt-mono' }, c.secret_ref) : '—'],
        ] }),
        c.note ? h(RawFold, { label: "Notes (click to expand)", text: c.note }) : null)))
    }

    function AccessList(props) {
      const accesses = props.items || []
      if (!accesses.length) return h('div', { className: 'rt-empty' }, "No access sessions yet")
      return h('div', { className: 'rt-pane' }, accesses.map((a) => h('div', {
        key: 'a' + a.id, className: 'rt-cred',
      },
        h(CardHead, {
          children: [
            h('span', { className: 'rt-cred-host', title: a.host }, (a.username ? a.username + '@' : '') + (a.host || "No host specified")),
            a.method ? h('span', { className: 'rt-tag rt-tag-active' }, a.method) : null,
            a.privilege ? h('span', { className: 'rt-tag' }, a.privilege) : null,
          ],
          actions: a.session_ref ? h('button', {
            className: 'rt-btn', style: { padding: '0 6px', fontSize: 11 },
            onClick: (e) => { e.stopPropagation(); copyText(String(a.session_ref || '')) },
          }, "Copy reference") : null,
        }),
        h(Meta, { compact: true, rows: [
          ["Host", h('span', { className: 'rt-mono' }, a.host || '—')],
          ["Username", a.username || '—'],
          ["Method", a.method || '—'],
          ["Privilege", a.privilege || '—'],
          ["Session reference", a.session_ref ? h('span', { className: 'rt-mono' }, a.session_ref) : '—'],
        ] }))))
    }

    /** 凭据 / 访问会话 / 攻击文件从「漏洞战果」移出，默认全部折叠，按需查看。 */
    function ArtifactsTab(props) {
      const eng = props.engagement
      const refreshKey = props.refreshKey || 0
      const [files, setFiles] = React.useState([])
      const [creds, setCreds] = React.useState([])
      const [accesses, setAccesses] = React.useState([])
      const [err, setErr] = React.useState(null)
      const [busy, setBusy] = React.useState(false)

      const load = () => {
        if (!eng) return
        setBusy(true); setErr(null)
        api({ op: 'attackFiles', engagement: eng }).then((r) => setFiles((r && r.items) || []), () => {})
        api({ op: 'credentials', engagement: eng }).then((r) => setCreds((r && r.items) || []), () => {})
        api({ op: 'access', engagement: eng }).then((r) => setAccesses((r && r.items) || []), () => {})
        setBusy(false)
      }
      React.useEffect(load, [eng, refreshKey])

      const fileCount = (files || []).reduce((n, g) => n + (g.files || []).length, 0)
      return h('div', { className: 'rt-main' },
        h('div', { className: 'rt-toolbar' },
          h('span', { style: { fontWeight: 600 } }, "Credentials & files"),
          h('span', { className: 'rt-tag' }, "Credentials " + creds.length),
          h('span', { className: 'rt-tag' }, "Access sessions " + accesses.length),
          h('span', { className: 'rt-tag' }, "Attack files " + fileCount),
          h('div', { className: 'rt-spacer' }),
          h('button', { className: 'rt-btn', disabled: busy, onClick: load }, busy ? "Refreshing…" : "Refresh")),
        err ? h('div', { className: 'rt-err' }, err) : null,
        h('div', { className: 'rt-body', style: { overflow: 'auto' } },
          h('details', { className: 'rt-card' },
            h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, "Credentials · " + creds.length + " (masked by default; click to view)"),
            h(CredentialList, { items: creds })),
          h('details', { className: 'rt-card' },
            h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, "Access session obtained · " + accesses.length),
            h(AccessList, { items: accesses })),
          h('details', { className: 'rt-card' },
            h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, "Attack files · " + fileCount),
            h(AttackFilesTab, { engagement: eng, refreshKey: refreshKey }))))
    }

    function FindingsTab(props) {
      const eng = props.engagement
      const refreshKey = props.refreshKey || 0
      const [sev, setSev] = React.useState('')
      const [status, setStatus] = React.useState('')
      const [q, setQ] = React.useState('')
      const [qApplied, setQApplied] = React.useState('')
      const [state, setState] = React.useState({ loading: false, error: null, total: 0, items: [], stats: null })
      const [files, setFiles] = React.useState([])
      const [openId, setOpenId] = React.useState(null)
      const [msg, setMsg] = React.useState(null)
      /* 默认按目标聚合：322 条平铺没法读，先看"哪台被打下什么" */
      const [grouped, setGrouped] = React.useState(true)
      /* 默认只看战果：已利用，或已记录 gained（拿到权限）。候选/误报不占首屏。 */
      const [resultsOnly, setResultsOnly] = React.useState(true)
      const collapse = useCollapse('findings:' + eng)

      const load = () => {
        if (!eng) return
        api({
          op: 'vulns', engagement: eng, severity: sev || undefined,
          status: status || undefined, q: qApplied || undefined, limit: 200,
        }).then((r) => {
          if (!r || r.ok === false) {
            setState({ loading: false, error: (r && r.error) || "Query failed", total: 0, items: [], stats: null })
            return
          }
          setState({ loading: false, error: null, total: r.total, items: r.items || [], stats: r.stats || null })
        }, (e) => setState({ loading: false, error: String((e && e.message) || e), total: 0, items: [], stats: null }))
        /* 攻击文件与漏洞的对应关系：attack_file 行上有 vuln_id / asset_id，
           这里读一次按 vuln_id 建索引，漏洞详情里直接列出"这条漏洞留下了哪些文件"。 */
        api({ op: 'attackFiles', engagement: eng }).then((r) => setFiles((r && r.items) || []), () => {})
      }
      React.useEffect(load, [eng, sev, status, qApplied, refreshKey])

      const setVulnStatus = (id, next) => {
        setMsg(null)
        api({ op: 'updateVuln', engagement: eng, id: id, patch: { status: next } }).then((r) => {
          if (!r || r.ok === false) { setMsg({ err: (r && r.error) || "Update failed" }); return }
          setMsg({ ok: "Updated to \"" + (STATUS_LABEL[next] || next) + "\"" })
          load()
        }, (e) => setMsg({ err: String((e && e.message) || e) }))
      }

      const stats = (state.stats && state.stats.bySeverity) ? state.stats : { bySeverity: {}, byStatus: {} }
      const needRestart = state.error !== null && String(state.error).indexOf('unknown op') >= 0
      /* gained 里也可能写「未利用 / 无权限」这类反证，不能当战果。 */
      const hasGain = (v) => {
        const g = String(v.gained || '').trim()
        return g !== '' && !/未利用|无权限|未记录|未获取|^—+$/.test(g)
      }
      const visibleItems = state.items.filter((v) => !resultsOnly
        || v.status === 'exploited'
        || hasGain(v))


      /* ── 结论行：只给结论，数字点一下就是筛选 ─────────────────────── */
      const concl = (key, label, value, active, onClick) => h('span', Object.assign({
        key: key, className: 'rt-concl-i' + (active ? ' on' : ''), title: "Click to filter / click again to clear",
      }, clickable(onClick, { label: "By \"" + label + "\" filter (" + (value || 0) + ")", expanded: active })),
        h('b', null, String(value || 0)), h('span', null, label))
      const conclusion = h('div', { className: 'rt-concl' },
        h('span', { className: 'rt-concl-group' }, "Achievements"),
        concl('exp', "Exploited", (stats.byStatus.exploited || 0), status === 'exploited', () => setStatus((v) => (v === 'exploited' ? '' : 'exploited'))),
        concl('gain', "Access gained", (stats.withGained || 0), false, () => {}),
        h('span', { className: 'rt-concl-group' }, "Coverage"),
        concl('crit', "Critical", (stats.bySeverity.critical || 0), sev === 'critical', () => setSev((v) => (v === 'critical' ? '' : 'critical'))),
        concl('high', "High", (stats.bySeverity.high || 0), sev === 'high', () => setSev((v) => (v === 'high' ? '' : 'high'))),
        h('details', { className: 'rt-concl-extra' },
          h('summary', null, "Confirmed " + (stats.byStatus.confirmed || 0) + " · Medium " + (stats.bySeverity.medium || 0)),
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', paddingTop: 4 } },
            concl('conf', "Confirmed", (stats.byStatus.confirmed || 0), status === 'confirmed', () => setStatus((v) => (v === 'confirmed' ? '' : 'confirmed'))),
            concl('med', "Medium", (stats.bySeverity.medium || 0), sev === 'medium', () => setSev((v) => (v === 'medium' ? '' : 'medium'))))),
        h('div', { className: 'rt-spacer' }),
        h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } },
          "Default: grouped by target · showing " + visibleItems.length + " / total " + (state.total || 0) + " entries · " + (stats.targetGroups || 0) + " targets"))

      const head = h('div', { className: 'rt-vrow head' },
        h('span', null, "Severity"), h('span', null, "Vulnerability / ID"), h('span', null, "Target"),
        h('span', null, "What was gained"), h('span', null, "Status"), h('span', null, "Confidence"))

      /* 攻击文件按 vuln_id 建索引（同一份文件只挂一条漏洞；没挂的归到"未关联"） */
      const allFiles = (files || []).flatMap((g) => (g.files || []).map((f) => Object.assign({ target: g.target }, f)))
      const filesByVuln = new Map()
      const orphanFiles = []
      for (const f of allFiles) {
        const vid = f.vuln_id === null || f.vuln_id === undefined ? null : Number(f.vuln_id)
        if (vid === null) { orphanFiles.push(f); continue }
        if (!filesByVuln.has(vid)) filesByVuln.set(vid, [])
        filesByVuln.get(vid).push(f)
      }

      /* 单条漏洞（行 + 展开详情），聚合视图与平铺视图共用 */
      const vulnRows = (v, compact) => {
        const out = []
        const gainedList = String(v.gained || '').split(/[、,;，；]/).map((x) => x.trim()).filter(Boolean)
        const open = openId === v.id
        out.push(h('div', {
          key: 'v' + v.id, className: 'rt-vrow', role: 'button', tabIndex: 0,
          style: compact ? { cursor: 'pointer', gridTemplateColumns: '58px minmax(0,1fr) 104px 68px' } : { cursor: 'pointer' },
          onClick: () => setOpenId(open ? null : v.id),
          onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpenId(open ? null : v.id) } },
        },
          h('span', null, h('span', { className: sevClass(v.severity) }, SEV_LABEL[v.severity] || v.severity)),
          h('span', { title: v.title || '' }, h('span', { className: 'rt-sec-caret' }, open ? '▾' : '▸'), (v.cve ? v.cve + ' ' : '') + (v.title || '')),
          compact ? null : h('span', { className: 'rt-mono', title: v.target || '' }, v.target || v.asset_ip || '—'),
          h('span', { title: v.gained || '' },
            gainedList.length
              ? h('span', { className: 'rt-gain', style: { maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-block' } }, gainedList[0] + (gainedList.length > 1 ? ' +' + (gainedList.length - 1) : ''))
              : h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, '—')),
          h('span', null, h('span', { className: 'rt-tag' }, STATUS_LABEL[v.status] || v.status)),
          compact ? null : h('span', null, v.confidence === null || v.confidence === undefined ? '—' : Math.round(v.confidence * 100) + '%')))
        if (openId !== v.id) return out
        out.push(h('div', {
          key: 'vd' + v.id, className: 'rt-vrow',
          style: { cursor: 'default', gridTemplateColumns: '1fr' },
        }, h('div', { className: 'rt-vdetail' },
          h(MetaBlock, { title: "Vulnerabilities", rows: [
            ["Severity", h('span', { className: sevClass(v.severity) }, SEV_LABEL[v.severity] || v.severity)],
            ["ID", v.cve || '—'],
            ["Status", h('span', { className: 'rt-tag' }, STATUS_LABEL[v.status] || v.status)],
            ["Confidence", v.confidence === null || v.confidence === undefined ? '—' : Math.round(v.confidence * 100) + '%'],
          ] }),
          h(MetaBlock, { title: "Target & source", rows: [
            ["Target", h('span', { className: 'rt-mono' }, v.target || '—')],
            ["Assets", (v.asset_ip || '—') + (v.segment_cidr ? ' · ' + v.segment_cidr : '')],
            ["Source", v.source || '—'],
            ["Discovered roles", v.found_by_agent || '—'],
            ["Discovered", fmt(v.found_at)],
            ["Evidence", (v.http_evidence || []).length + " HTTP entries · " + (v.shot_count || 0) + " screenshots"],
          ] }),
          h(MetaBlock, { title: "What was gained", children: h('div', { className: 'rt-gain-list' },
            gainedList.length
              ? gainedList.map((g, gi) => h('span', { key: 'g' + gi, className: 'rt-gain' }, g))
              : h('span', { className: 'rt-summary-muted' },
                  "Not recorded — after gaining access/results, use redteam_vuln_update to fill in gained (e.g. server access, intranet tunnel, admin account)")) }),
          h(MetaBlock, { title: "Evidence", children: detailEvidence(v) }),
          (() => {
            const mine = filesByVuln.get(Number(v.id)) || []
            return h(MetaBlock, { title: "Attack files", children: mine.length
              ? h('div', null, mine.map((f, fi) => h('div', { key: 'af' + fi, className: 'rt-evidence-card' },
                  h('div', { className: 'rt-evidence-card-head' },
                    '[' + (f.kind || 'file') + '] ' + (f.name || "(unnamed)")),
                  f.description ? h('div', { className: 'rt-evidence-card-meta' }, f.description) : null,
                  h('div', { className: 'rt-mono rt-evidence-card-meta' }, f.path || ''))))
              : h('span', { className: 'rt-summary-muted' },
                  " (none) use redteam_attack_file_add to archive the script/shell/EXP that exploited this vulnerability, and include vuln_id") })
          })(),
          h('div', { className: 'rt-actions' },
            h('button', { className: 'rt-btn', onClick: (e) => { e.stopPropagation(); setVulnStatus(v.id, 'confirmed') } }, "Confirm"),
            h('button', { className: 'rt-btn', onClick: (e) => { e.stopPropagation(); setVulnStatus(v.id, 'exploited') } }, "Exploited"),
            h('button', { className: 'rt-btn', onClick: (e) => { e.stopPropagation(); setVulnStatus(v.id, 'false-positive') } }, "False positive"),
            h('button', { className: 'rt-btn', onClick: (e) => { e.stopPropagation(); setVulnStatus(v.id, 'fixed') } }, "Fixed")))))
        return out
      }

      const rows = []
      if (grouped) {
        /* 按目标聚合成组：先看"哪台被打下什么"，再点进去看具体漏洞 */
        const groups = new Map()
        for (const v of visibleItems) {
          const key = targetKeyOf(v)
          if (!groups.has(key)) groups.set(key, [])
          groups.get(key).push(v)
        }
        const SEV_RANK = { critical: 0, high: 1, medium: 2, low: 3, info: 4 }
        const list = Array.from(groups.entries()).map(([key, vs]) => ({
          key,
          vulns: vs,
          top: vs.slice().sort((a, b) => (SEV_RANK[a.severity] ?? 9) - (SEV_RANK[b.severity] ?? 9))[0],
          gained: Array.from(new Set(vs.flatMap((v) => String(v.gained || '').split(/[、,;，；]/).map((x) => x.trim()).filter(Boolean)))),
          exploited: vs.filter((v) => v.status === 'exploited').length,
        })).sort((a, b) => (SEV_RANK[a.top.severity] ?? 9) - (SEV_RANK[b.top.severity] ?? 9) || b.vulns.length - a.vulns.length)
        for (const g of list) {
          const key = 'target:' + g.key
          const defOpen = false
          rows.push(h(Section, {
            key: 'sec:' + g.key, tone: 'target',
            title: g.key,
            count: g.vulns.length + " vulnerabilities",
            sub: [
              SEV_LABEL[g.top.severity] || g.top.severity,
              g.exploited ? "Exploited " + g.exploited : null,
              g.top.asset_ip && g.top.asset_ip !== g.key ? "Assets " + g.top.asset_ip : null,
            ].filter(Boolean).join(' · '),
            right: g.gained.length
              ? g.gained.slice(0, 2).join(' / ') + (g.gained.length > 2 ? ' +' + (g.gained.length - 2) : '')
              : "Privilege not recorded",
            open: collapse.isOpen(key, defOpen),
            onToggle: collapse.toggle(key, defOpen),
          }, g.vulns.map((v) => vulnRows(v, true))))
        }
        if (!list.length && !state.loading && !state.error) {
          rows.push(h('div', { key: 'none', className: 'rt-empty' }, resultsOnly ? "No exploited or access-gained findings yet; click \"Show all\" to see candidate vulnerabilities." : "No vulnerability records"))
        }
      } else {
        for (const v of visibleItems) rows.push(...vulnRows(v))
      }

      const toolbar = h('div', { className: 'rt-toolbar' },
        h('input', {
          className: 'rt-input', style: { flex: '1 1 140px' }, placeholder: "Search title / CVE / target (Enter)",
          value: q, onChange: (e) => setQ(e.target.value),
          onKeyDown: (e) => { if (e.key === 'Enter') setQApplied(q) },
        }),
        h('button', { className: 'rt-btn', onClick: () => setQApplied(q) }, "Search"),
        h('select', { className: 'rt-input', value: sev, onChange: (e) => setSev(e.target.value) },
          h('option', { value: '' }, "All severities"),
          h('option', { value: 'critical' }, "Critical"),
          h('option', { value: 'high' }, "High"),
          h('option', { value: 'medium' }, "Medium"),
          h('option', { value: 'low' }, "Low"),
          h('option', { value: 'info' }, "Info")),
        h('select', { className: 'rt-input', value: status, onChange: (e) => setStatus(e.target.value) },
          h('option', { value: '' }, "All statuses"),
          h('option', { value: 'candidate' }, "To verify"),
          h('option', { value: 'confirmed' }, "Confirmed"),
          h('option', { value: 'exploited' }, "Exploited"),
          h('option', { value: 'false-positive' }, "False positive"),
          h('option', { value: 'fixed' }, "Fixed")),
        h('button', {
          className: 'rt-btn' + (resultsOnly ? ' rt-btn-primary' : ''),
          title: "By default shows only exploited results or those with recorded gained; click to show all candidate/confirmed vulnerabilities",
          onClick: () => setResultsOnly((v) => !v),
        }, resultsOnly ? "Results only ✓" : "Show all"))

      return h('div', { className: 'rt-main' }, toolbar, conclusion,
        h('div', { className: 'rt-subtabs' },
          h('span', { className: 'rt-subtab on' }, "Vulnerability " + visibleItems.length),
          h('div', { className: 'rt-spacer' }),
          grouped ? h('button', {
            className: 'rt-btn', title: "Expand all targets",
            onClick: () => collapse.setAll(visibleItems.map((v) => 'target:' + targetKeyOf(v)), true),
          }, "Expand all") : null,
          grouped ? h('button', {
            className: 'rt-btn', title: "Collapse all targets",
            onClick: () => collapse.setAll(visibleItems.map((v) => 'target:' + targetKeyOf(v)), false),
          }, "Collapse all") : null,
          h('button', {
            className: 'rt-btn' + (grouped ? ' rt-btn-primary' : ''),
            title: grouped ? "Current: grouped by target (see what was taken on each host first)" : "Current: flat list of each vulnerability",
            onClick: () => setGrouped((g) => !g),
          }, grouped ? "Grouped by target" : "Flat list")),
        msg ? h('div', { className: msg.err ? 'rt-err' : 'rt-foot' }, msg.err || msg.ok) : null,
        needRestart ? h('div', { className: 'rt-empty' }, "The host code for this module has been updated; restart dsh web once for it to take effect") : null,
        state.error && !needRestart ? h('div', { className: 'rt-err' }, state.error) : null,
        h('div', { className: 'rt-table' }, grouped ? null : head, rows,
          !state.loading && !visibleItems.length && !state.error
            ? h('div', { className: 'rt-empty' }, resultsOnly ? "No exploited or access-gained findings yet; click \"Show all\" to see candidate vulnerabilities." : "No vulnerability records")
            : null))
    }

    /* ---------------------------------------------------------- 得分复现报告 */
    /**
     * 报告分组兜底：host 只给平铺条目时，用 scoreChain 的阶段信息把条目按攻击链顺序分组。
     * 依据是两边共同的 score_hit id —— scoreChain 的每条 item 都带 stage_code，
     * scoreReport 的每条 item 带同样的 id。这样即使 host 侧版本较旧或阶段行缺失，
     * 报告页也能正常显示，而不是误报"还没有可交付的成果"。
     */
    function groupByStage(reportItems, chain) {
      const byId = new Map((reportItems || []).map((x) => [x.id, x]))
      const groups = []
      const stageList = (chain && chain.stages) || []
      stageList.forEach((st, si) => {
        const items = (st.items || []).map((x) => byId.get(x.id)).filter(Boolean)
        if (items.length === 0) return
        groups.push({ code: st.code, name: st.name, color: st.color || '#64748b',
          ordinal: st.ordinal || si + 1, points: st.points || 0, cumulative: st.cumulative || 0, items })
      })
      /* scoreChain 完全没有阶段信息时，至少把得分归到「其他」，不要让条目凭空消失 */
      const grouped = new Set(groups.reduce((acc, g) => acc.concat(g.items.map((x) => x.id)), []))
      const rest = (reportItems || []).filter((x) => !grouped.has(x.id))
      if (rest.length > 0) {
        groups.push({ code: 'other', name: "Other scores", color: '#64748b', ordinal: groups.length + 1,
          points: rest.reduce((n, x) => n + (x.counted ? x.points : 0), 0),
          cumulative: 0, items: rest })
      }
      return groups
    }


    /* ---------------------------------------------------------- 报告 v2：模板化页面 */
    /**
     * 页面结构严格按交付模板：
     *   一、资产归属证明（互联网 / 内网入口）
     *   二、得分汇总表（总表 + 2.1-2.3 分段表）
     *   三、得分点复现（互联网 / 边界隧道 / 内网网段 / 靶标）
     * 页面和下载的 Markdown 都由 host 的 report model 生成，避免两边字段漂移。
     */
    function ReportV2(props) {
      const { report, eng, mdText, busy, load, copy, download, msg } = props
      const summary = report.summary || {}
      const table = (headers, rows) => {
        const head = h('thead', null, h('tr', null, headers.map((v, i) => h('th', { key: 'h' + i }, v))))
        const body = h('tbody', null, (rows || []).map((row, ri) => h('tr', { key: 'r' + ri },
          row.map((v, ci) => h('td', { key: 'c' + ci }, v === null || v === undefined || v === '' ? '—' : v)))))
        return h('div', { className: 'rt-r2-table-wrap' },
          h('table', { className: 'rt-r2-table' }, head, body))
      }
      const proofCard = (g) => h('div', { className: 'rt-r2-proof', key: 'proof' + (g.asset.id || g.asset.ip) },
        h('div', { className: 'rt-r2-proof-head' },
          h('b', { className: 'rt-mono' }, g.asset.ip || g.asset.primary_name || "Unnamed asset"),
          g.asset.primary_name ? h('span', { className: 'rt-r2-muted' }, g.asset.primary_name) : null,
          h('div', { className: 'rt-spacer' }),
          h('span', { className: 'rt-tag' }, g.type),
          h('span', { className: 'rt-tag ' + (g.strength === '强' ? 'rt-tag-live' : 'rt-tag-warn') }, "Proof " + (STRENGTH_LABEL[g.strength] || g.strength))),
        h('div', { className: 'rt-r2-proof-line' }, h('b', null, "Ownership evidence "), g.proof || "To add"),
        (g.shots || []).length > 0
          ? h(ShotStrip, { eng: eng, shots: g.shots, total: g.shots.length, title: "Ownership screenshot" })
          : h('div', { className: 'rt-r2-empty' }, "Ownership screenshot incomplete"))
      const proofSection = (title, list) => h('div', null,
        h('h3', { className: 'rt-r2-h3' }, title),
        (list || []).length === 0
          ? h('div', { className: 'rt-r2-empty' }, "No corresponding asset evidence collected.")
          : h('div', { className: 'rt-r2-proof-grid' }, list.map(proofCard)))
      const code = (text, label, lang) => h('div', { className: 'rt-r2-code' },
        h('div', { className: 'rt-r2-code-head' },
          h('span', null, label), h('div', { className: 'rt-spacer' }),
          h('button', { className: 'rt-btn', onClick: () => copy(String(text || ''), label) }, "Copy")),
        h('pre', { className: 'rt-r2-pre' }, String(text || '')))
      const reproItem = (x, heading) => h('div', { className: 'rt-r2-item', key: 'ri' + heading },
        h('h5', { className: 'rt-r2-h5' }, heading + ' ' + (x.target || x.asset_ip || '')),
        h('div', { className: 'rt-r2-item-line' },
          h('b', null, "Vulnerability description "),
          x.vuln ? [x.vuln.cve, x.vuln.title].filter(Boolean).join(' ') : (x.how || x.point_name)),
        x.vuln_source === 'step' ? h('div', { className: 'rt-r2-muted' }, "Vulnerability linked from attack steps; not explicitly filled when scoring") : null,
        x.evidence ? h('div', { className: 'rt-r2-item-line' }, h('b', null, "Result "), x.evidence) : null,
        x.replay_cmd ? code(x.replay_cmd, /^(powershell|pwsh)/i.test(x.replay_cmd) ? 'PowerShell' : "Bash / commands", 'cmd') : null,
        (x.requests || []).slice(0, 3).map((q, qi) => q.request ? code(q.request, "Yakit / HTTP message " + (qi + 1), 'http') : null),
        (!x.replay_cmd && !(x.requests || []).some((q) => q.request))
          ? h('div', { className: 'rt-r2-gap' }, "Reproduction gap: no real command or HTTP message was retained.") : null,
        (x.attack_files || []).length > 0
          ? h('div', { className: 'rt-r2-item-line' }, h('b', null, "Attack files "),
              h('span', { className: 'rt-mono' }, x.attack_files.map((f) => f.path).join(", "))) : null,
        (x.steps || []).some((s) => s.evidence_ref)
          ? h('div', { className: 'rt-r2-item-line' }, h('b', null, "Evidence files "),
              h('span', { className: 'rt-mono' }, Array.from(new Set(x.steps.map((s) => s.evidence_ref).filter(Boolean))).join(", "))) : null,
        (x.shots || []).length > 0 ? h(ShotStrip, { eng: eng, shots: x.shots, total: x.shots.length, title: "Reproduction screenshots" }) : null,
        (x.gaps || []).length > 0 ? h('div', { className: 'rt-r2-gap' }, "Reproduction material:" + x.gaps.join("; ")) : null)
      const reproList = (list, headingPrefix, kind) => (list || []).map((g, i) => {
        if (kind === 'boundary') {
          return h('div', { className: 'rt-r2-group', key: 'b' + i },
            h('h4', { className: 'rt-r2-h4' }, headingPrefix + (i + 1) + " tunnels" + (i + 1)),
            h('div', { className: 'rt-r2-item-line' }, h('b', null, "Entry "), h('span', { className: 'rt-mono' }, g.entry || '—')),
            g.tunnel
              ? h('div', { className: 'rt-r2-item-line' }, h('b', null, "Tunnel "), h('span', { className: 'rt-mono' },
                  (g.tunnel.kind || 'socks5') + ' ' + (g.tunnel.listen || '') + (g.tunnel.reach ? ' → ' + g.tunnel.reach : '')))
              : h('div', { className: 'rt-r2-gap' }, "Tunnel record missing; setup evidence needed."),
            g.tunnel && g.tunnel.command ? code(g.tunnel.command, "Tunnel setup command", 'cmd') : null,
            g.items.map((x, j) => reproItem(x, headingPrefix + (i + 1) + '.' + (j + 1))))
        }
        if (kind === 'internet') {
          return h('div', { className: 'rt-r2-group', key: 'g' + i },
            h('h4', { className: 'rt-r2-h4' }, headingPrefix + (i + 1) + ' ' + (g.asset.ip || g.asset.primary_name || "Unnamed asset")),
            g.items.map((x, j) => reproItem(x, headingPrefix + (i + 1) + '.' + (j + 1))))
        }
        return h('div', { className: 'rt-r2-group', key: 's' + i },
          h('h4', { className: 'rt-r2-h4' }, headingPrefix + (i + 1) + ' ' + (g.label || "Subnet") + ' “' + (g.cidr || "Unassigned subnet") + '”'),
          (g.assets || []).map((a, ai) => h('div', { className: 'rt-r2-asset', key: 'a' + ai },
            h('h5', { className: 'rt-r2-h5' }, (a.asset.ip || a.asset.primary_name || "Unnamed asset")),
            a.items.map((x, xi) => reproItem(x, headingPrefix + (i + 1) + '.' + (ai + 1) + '.' + (xi + 1))))))
      })
      const stageSection = (s, i) => {
        const code = s.code
        const list = (report.stage_tables && report.stage_tables[code]) || []
        const headers = code === 'internet' ? ["#", "Scoring items", "Points", 'URL', "Login credentials"]
          : code === 'boundary' ? ["#", "Scoring items", "Points", "Internet entry points"]
            : ["#", "Scoring items", "Points", "Assets", "Credentials"]
        const rows = list.map((r) => code === 'internet' ? [r.seq, r.point_name, '+' + r.points, r.url, r.credential]
          : code === 'boundary' ? [r.seq, r.point_name, '+' + r.points, r.entry]
            : [r.seq, r.point_name, '+' + r.points, r.asset, r.credential])
        return h('div', { key: 'st' + code },
          h('h3', { className: 'rt-r2-h3' }, '2.' + (i + 1) + ' ' + s.name + "(" + s.count + " items / +" + s.points + " pts)"),
          list.length === 0 ? h('div', { className: 'rt-r2-empty' }, "No scoring items in this phase.") : table(headers, rows))
      }
      return h('div', { className: 'rt-main rt-r2' },
        h('div', { className: 'rt-toolbar rt-r2-toolbar' },
          h('span', { style: { fontWeight: 700 } }, "Red Team Score Report"),
          h('span', { className: 'rt-tag rt-tag-live' }, "Total " + summary.points + " pts"),
          h('span', { className: 'rt-tag' }, summary.count + " scoring items"),
          h('span', { className: 'rt-tag' + (summary.incomplete ? ' rt-tag-warn' : ' rt-tag-live') }, "Reproducible " + (summary.count - (summary.incomplete || 0)) + '/' + summary.count),
          h('div', { className: 'rt-spacer' }),
          h('button', { className: 'rt-btn', disabled: busy || !mdText, onClick: () => copy(mdText, "Full report") }, "Copy full text"),
          h('button', { className: 'rt-btn', disabled: busy || !mdText, onClick: () => download(mdText, report.target || eng) }, "Download .md"),
          h('button', { className: 'rt-btn', disabled: busy, onClick: load }, busy ? "Generating…" : "Regenerate")),
        msg ? h('div', { className: msg.err ? 'rt-err' : 'rt-foot' }, msg.err || msg.ok) : null,
        h('div', { className: 'rt-r2-scroll' },
          h('section', { className: 'rt-r2-section', id: 'rt-r2-assets' },
            h('h2', { className: 'rt-r2-h2' }, "1. Asset ownership proof"),
            proofSection("1.1 Internet asset ownership proof", report.asset_proof && report.asset_proof.internet),
            proofSection("1.2 Intranet entry asset ownership proof", report.asset_proof && report.asset_proof.internal_entry)),
          h('section', { className: 'rt-r2-section', id: 'rt-r2-scores' },
            h('h2', { className: 'rt-r2-h2' }, "2. Score summary table"),
            table(["Phase", "Scoring items", "Score"], (report.stage_summary || []).map((s) => [s.name, s.count, '+' + s.points])),
            (report.stage_summary || []).map(stageSection)),
          h('section', { className: 'rt-r2-section', id: 'rt-r2-repro' },
            h('h2', { className: 'rt-r2-h2' }, "3. Scoring item reproduction"),
            h('h3', { className: 'rt-r2-h3' }, "3.1 Internet asset scoring reproduction"),
            (report.repro && report.repro.internet || []).length === 0 ? h('div', { className: 'rt-r2-empty' }, "No internet asset scoring items.") : reproList(report.repro.internet, '3.1.', 'internet'),
            h('h3', { className: 'rt-r2-h3' }, "3.2 Internet boundary breach reproduction"),
            (report.repro && report.repro.boundary || []).length === 0 ? h('div', { className: 'rt-r2-empty' }, "No boundary breach scoring items.") : reproList(report.repro.boundary, '3.2.', 'boundary'),
            h('h3', { className: 'rt-r2-h3' }, "3.3 Intranet asset scoring reproduction"),
            (report.repro && report.repro.internal_segments || []).length === 0 ? h('div', { className: 'rt-r2-empty' }, "No intranet asset scoring items.") : reproList(report.repro.internal_segments, '3.3.', 'internal'))))
    }


    function ReportTab(props) {
      const eng = props.engagement
      const refreshKey = props.refreshKey || 0
      const [data, setData] = React.useState(null)
      const [err, setErr] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [msg, setMsg] = React.useState(null)
      /* 报告按阶段折叠：默认全开，折叠状态按靶标记住（阶段多时便于逐段交付） */
      const collapse = useCollapse('report:' + eng)

      const load = () => {
        if (!eng) return
        setBusy(true); setMsg(null)
        api({ op: 'scoreReport', engagement: eng }).then((r) => {
          if (!r || r.ok === false) { setBusy(false); setErr((r && r.error) || "Generation failed"); return }
          /* 老 host 只给平铺条目、不给阶段分组（或阶段行缺失）：自己按阶段分组，
             否则报告页会误报"还没有可交付的成果"。分组数据取自 scoreChain。 */
          if ((!r.stages || r.stages.length === 0) && (r.items || []).length > 0) {
            api({ op: 'scoreChain', engagement: eng }).then((c) => {
              setBusy(false); setErr(null); setData(Object.assign({}, r, { stages: groupByStage(r.items, c) }))
            }, () => { setBusy(false); setErr(null); setData(r) })
            return
          }
          setBusy(false); setErr(null); setData(r)
        }, (e) => { setBusy(false); setErr(String((e && e.message) || e)) })
      }
      React.useEffect(load, [eng, refreshKey])

      /* 复制结果必须是真实的：clipboard API 失败时（非安全上下文/失焦/被拒）要如实提示，
         否则用户以为复制成功、粘到 Yakit 里是空的。 */
      const copy = (text, label) => copyWithFeedback(text, label, (okFlag, message) => {
        setMsg(okFlag ? { ok: message } : { err: message })
      })
      const download = (text, label) => {
        try {
          const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' })
          const url = URL.createObjectURL(blob)
          const a = document.createElement('a')
          a.href = url
          /* 文件名跟靶标走：保留中文，只替换文件系统非法字符；
             旧实现用 \w 白名单，中文全变下划线，才出现 report-__________.md。 */
          const safe = String(label || 'score')
            .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 80) || 'score'
          a.download = 'report-' + safe + '.md'
          a.click()
          URL.revokeObjectURL(url)
          setMsg({ ok: "Downloaded:" + label })
        } catch (e) { setMsg({ err: "Download failed:" + ((e && e.message) || e) }) }
      }

      const items = (data && data.items) || []
      const stages = (data && data.stages) || []
      const summary = (data && data.summary) || null
      const mdText = (data && data.markdown) || ''
      const report = (data && data.report) || null
      /* host 新版本返回模板化 report model：页面直接按同一份数据渲染；旧 host 保持下方旧卡片。 */
      if (report !== null) {
        return h(ReportV2, {
          report: report, eng: eng, mdText: mdText, busy: busy, load: load,
          copy: copy, download: download, msg: msg,
        })
      }
      /* 不可复现的条目 + 具体缺什么：只给“可复现 21/51”没有行动价值，
         用户需要知道是哪 30 条、缺请求还是缺命令/截图。 */
      const gapItems = items.filter((x) => x.incomplete === true || (Array.isArray(x.gaps) && x.gaps.length > 0))
      const gapPreview = gapItems.slice(0, 12).map((x) => h('div', {
        key: 'gap' + x.id, className: 'rt-rep-missing', style: { marginBottom: 4 },
      }, '#' + x.seq + ' ' + x.point_name + ' · ' + (x.target || x.asset_ip || "Target not labeled") + ": "
        + ((x.gaps || []).join("; ") || "Missing reproduction material")))
      /* 面板里的四段式全文：与下载/导出的 Markdown 同源。
         去掉 HTML 锚点（Markdown 组件不解析）与图片行（面板里走卡片视图的 ShotStrip），
         避免把 `![证据](shots/x.png)` 当普通段落显示。 */
      const fullText = mdText
        .replace(/^<a id="[^"]*"><\/a>\s*$/gm, '')
        .replace(/^!\[[^\]]*\]\([^)]*\)\s*$/gm, "> See the card view below or the export bundle for evidence screenshots.")
      const CIRCLED = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩', '⑪', '⑫', '⑬', '⑭', '⑮', '⑯', '⑰', '⑱', '⑲', '⑳']

      /* 每项一条，平铺不折叠：目标 → 拿到什么 → 复现请求（可直接粘进 Yakit）→ 响应 */
      const card = (x) => h('div', { key: 'r' + x.id, className: 'rt-rep' },
        h('div', { className: 'rt-rep-head' },
          h('span', { className: 'rt-rep-idx' }, String(x.seq)),
          h('span', { className: 'rt-rep-name' }, x.point_name),
          h('span', { className: 'rt-flow-pts' }, '+' + x.points + " pts"),
          x.nth_of_point > 1 ? h('span', { className: 'rt-tag' }, "Same-type No. " + x.nth_of_point + " times") : null,
          h('div', { className: 'rt-spacer' }),
          h('button', {
            className: 'rt-btn', style: { padding: '0 6px', fontSize: 11 },
            onClick: () => copy((x.requests || []).map((v) => v.request || '').filter(Boolean).join('\n\n'), "No. " + x.seq + " requests"),
          }, "Copy request")),
        h('div', { className: 'rt-rep-meta' },
          h('span', null, h('b', null, "Target ")), h('span', { className: 'rt-mono' }, x.target || x.asset_ip || '—')),
        x.gained ? h('div', { className: 'rt-rep-meta' }, h('b', null, "Gained "), h('span', null, x.gained)) : null,
        x.vuln ? h('div', { className: 'rt-rep-meta' }, h('b', null, "Exploit vulnerability "),
          h('span', null, [x.vuln.cve, x.vuln.title].filter(Boolean).join(' ')
            + (x.vuln_source === 'step' ? " (linked from attack steps)" : ''))) : null,
        x.evidence ? h('div', { className: 'rt-rep-meta' }, h('b', null, "Result "),
          h('span', null, String(x.evidence).replace(/\n+/g, ' '))) : null,
        x.recorded_at ? h('div', { className: 'rt-rep-meta' }, h('b', null, "Obtained at "),
          h('span', null, fmt(x.recorded_at) + (x.recorded_by ? "(" + (ROLE_LABEL[x.recorded_by] || x.recorded_by) + ")" : ''))) : null,
        h(ShotStrip, { eng: eng, shots: x.shots, total: x.shot_total,
          title: "Evidence screenshot" + ((x.shots || []).length > 0 ? '' : '') }),
        /* ── 复现步骤：动作记录（含实际命令与回显）+ 凭据 + 隧道 + WebShell ─────
           报告的交付价值全在这块：账号密码怎么来的、隧道怎么搭的，用户照着就能复现。 */
        h('details', { className: 'rt-rep-trace', open: x.incomplete === true || (x.steps || []).length === 0 },
          h('summary', { className: 'rt-rep-trace-head', style: { cursor: 'pointer' } },
            h('span', { className: 'rt-rep-trace-title' }, "Reproduction steps (click to expand)"),
            (x.steps || []).length ? h('span', { className: 'rt-tag' }, (x.steps || []).length + " actions") : null,
            (x.credentials || []).length ? h('span', { className: 'rt-tag' }, (x.credentials || []).length + " credentials") : null,
            (x.tunnels || []).length ? h('span', { className: 'rt-tag' }, (x.tunnels || []).length + " tunnels") : null,
            x.incomplete ? h('span', { className: 'rt-tag rt-tag-warn' }, "Reproduction material incomplete") : h('span', { className: 'rt-tag rt-tag-live' }, "Reproducible")),
          h('div', { style: { paddingTop: 6 } },
          x.how ? h('div', { className: 'rt-rep-trace-how' }, x.how) : null,
          (x.steps || []).length === 0
            ? h('div', { className: 'rt-rep-missing' },
                "This entry has no linked action steps; see \"Reproduction\" above for the reproduction entry. To record actions, use redteam_chain_add (title / detail / tool / result); scoring can also include point_code + evidence to do both at once.")
            : (x.steps || []).map((s, si) => h('div', { key: 's' + s.id, className: 'rt-rep-step' },
                h('div', { className: 'rt-rep-step-head' },
                  h('span', { className: 'rt-rep-step-no' }, String(si + 1)),
                  h('span', { className: 'rt-rep-step-title' }, s.title || "(unnamed action)"),
                  s.agent ? h('span', { className: 'rt-tag' }, ROLE_LABEL[s.agent] || s.agent) : null,
                  s.stage_code ? h('span', { className: 'rt-tag' }, s.stage_code) : null,
                  s.inferred ? h('span', { className: 'rt-tag' }, "Inferred from same asset") : null,
                  h('div', { className: 'rt-spacer' }),
                  s.recorded_at ? h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } }, fmt(s.recorded_at)) : null),
                s.detail ? h('div', { className: 'rt-rep-step-detail' }, s.detail) : null,
                h('div', { className: 'rt-rep-step-cmd' },
                  h('b', null, "Execute "),
                  s.tool
                    ? h('span', { className: 'rt-mono' }, s.tool)
                    : h('span', { style: { color: 'var(--dsw-alias-state-warn-primary, #f59e0b)' } }, "Actual command not recorded (redteam_chain_add's tool)")),
                s.tool ? h('div', { style: { marginTop: 3 } },
                  h('button', {
                    className: 'rt-btn', style: { padding: '0 6px', fontSize: 11 },
                    onClick: () => copy(String(s.tool), "No. " + (si + 1) + " commands"),
                  }, "Copy command")) : null,
                s.result ? h('div', { className: 'rt-rep-step-result' }, h('b', null, "Result "), String(s.result).replace(/\n+/g, ' ')) : null,
                s.evidence_ref ? h('div', { className: 'rt-rep-step-result' }, h('b', null, "Evidence "), h('span', { className: 'rt-mono' }, s.evidence_ref)) : null)),
          /* 账号密码怎么来的：凭据的来源 + 取得方式 */
          (x.credentials || []).length
            ? h('div', { className: 'rt-rep-src' },
                h('div', { className: 'rt-rep-src-title' }, "Credentials obtained (source traceable)"),
                (x.credentials || []).map((c) => h('div', { key: 'c' + c.id, className: 'rt-kv' },
                  h('b', { className: 'rt-mono', style: { minWidth: 120 } }, c.host || '—'),
                  h('span', null, (c.username || "(no username)") + ' / ' + (c.secret_type || 'password')
                    + (c.privilege ? " · Privilege " + c.privilege : '')
                    + " · Source " + (c.source || "Not labeled")
                    + (c.tool ? " · Obtained via " + String(c.tool).replace(/\n+/g, ' ').slice(0, 160) : '')))))
            : null,
          /* 隧道怎么搭的 */
          (x.tunnels || []).length
            ? h('div', { className: 'rt-rep-src' },
                h('div', { className: 'rt-rep-src-title' }, "Tunnel / channel used"),
                (x.tunnels || []).map((t) => h('div', { key: 't' + t.id, className: 'rt-kv' },
                  h('b', { className: 'rt-mono', style: { minWidth: 120 } }, (t.kind || 'socks5') + ' ' + (t.listen || '')),
                  h('span', null, "Entry " + (t.entry || "Not registered")
                    + (t.reach ? " · Reachable " + t.reach : '')
                    + " · Target side " + (t.entry_kind || "Not declared")
                    + (t.legit === false ? " · ⚠️ does not cross the target boundary" : '')
                    + (t.status ? ' · ' + t.status : '')
                    + (t.command ? " · Command " + String(t.command).replace(/\n+/g, ' ').slice(0, 160) : '')))))
            : null,
          (x.webshells || []).length
            ? h('div', { className: 'rt-rep-src' },
                h('div', { className: 'rt-rep-src-title' }, "WebShell used"),
                (x.webshells || []).map((w) => h('div', { key: 'w' + w.id, className: 'rt-kv' },
                  h('b', { className: 'rt-mono', style: { minWidth: 120 } }, w.shell_type || 'shell'),
                  h('span', null, (w.url || ''),
                    w.pass_key ? h(React.Fragment, null, " · Password/key ", h(SecretText, { value: w.pass_key })) : null,
                    (w.privilege ? " · Privilege " + w.privilege : '') + (w.status ? ' · ' + w.status : '')))))
            : null,
          /* 攻击文件：报告复现要能落到具体脚本/POC/EXP，而不只是说"工具已跑过" */
          (x.attack_files || []).length
            ? h('div', { className: 'rt-rep-src' },
                h('div', { className: 'rt-rep-src-title' }, "Attack files (reproducible paths)"),
                (x.attack_files || []).map((f) => h('div', { key: 'f' + f.id, className: 'rt-kv' },
                  h('b', { className: 'rt-mono', style: { minWidth: 120 } }, f.name || "File"),
                  h('span', null,
                    (f.kind ? ' · ' + f.kind : '')
                    + (f.description ? ' · ' + f.description : '')
                    + ' · ',
                    h('span', { className: 'rt-mono' }, f.path || '')))))
            : null,
          (x.gaps || []).length ? h('div', { className: 'rt-rep-missing' }, "Reproduction material:" + x.gaps.join("; ")) : null),
        (x.requests || []).length === 0
          ? h('div', { className: 'rt-rep-missing' }, "This entry has no raw HTTP message (the result was obtained via CLI/another protocol; see \"Reproduction steps\" above)")
          : (x.requests || []).map((r, ri) => h('div', { key: 'q' + ri, className: 'rt-rep-req' },
              h('div', { className: 'rt-rep-req-head' },
                h('span', null, "Reproduction request " + (ri + 1) + (r.source === 'auto' ? " (auto-matched by target path; please verify)" : '')),
                h('span', { className: 'rt-tag' }, (r.method || 'GET') + ' ' + (r.status === null || r.status === undefined ? '' : r.status)),
                h('div', { className: 'rt-spacer' }),
                h('button', {
                  className: 'rt-btn', style: { padding: '0 6px', fontSize: 11 },
                  onClick: () => copy(String(r.request || ''), "Request " + (ri + 1)),
                }, "Copy to Yakit")),
              h('pre', { className: 'rt-rep-http' }, r.request || ((r.method || 'GET') + ' ' + (r.url || '') + ' HTTP/1.1')),
              r.response ? h('div', null,
                h('div', { className: 'rt-rep-req-head' }, h('span', null, "Response summary")),
                h('pre', { className: 'rt-rep-http', style: { maxHeight: 160 } }, String(r.response).slice(0, 1600))) : null)),
        x.note ? h('div', { className: 'rt-rep-meta' }, h('b', null, "Notes "), h('span', null, x.note)) : null))

      return h('div', { className: 'rt-main' },
        h('div', { className: 'rt-toolbar' },
          h('span', { style: { fontWeight: 600 } }, "Red Team Score Report (four sections)"),
          summary ? h('span', { className: 'rt-tag rt-tag-live' }, "Total " + summary.points + " pts") : null,
          summary ? h('span', { className: 'rt-tag' }, summary.count + " scoring items") : null,
          summary ? h('span', { className: 'rt-tag' + (summary.missingRequests ? '' : ' rt-tag-live') },
            summary.withRequests + '/' + summary.count + " items with raw requests") : null,
          summary ? h('span', {
            className: 'rt-tag' + (summary.incomplete ? ' rt-tag-warn' : ' rt-tag-live'),
            title: "Whether the reproduction chain is complete: has attack steps, records actual commands, links vulnerabilities/credentials/tunnels",
          }, "Reproducible " + (summary.count - (summary.incomplete || 0)) + '/' + summary.count) : null,
          summary && summary.serviceCappedExcluded
            ? h('span', {
                className: 'rt-tag rt-tag-warn',
                title: (summary.serviceCapped || []).map((x) => (x.service || '') + " | " + (x.point_name || '')).join('\n')
                  || "Duplicate account/database privilege hits on the same asset+port: service already maxed out, not scored, excluded from the report",
              }, "Same service maxed out, not scored " + summary.serviceCappedExcluded)
            : null,
          h('div', { className: 'rt-spacer' }),
          h('button', { className: 'rt-btn', disabled: busy || !mdText, onClick: () => copy(mdText, "Full report") }, "Copy full text"),
          h('button', { className: 'rt-btn', disabled: busy || !mdText, onClick: () => download(mdText, (data && data.target) || eng) }, "Download .md"),
          h('button', { className: 'rt-btn', disabled: busy, onClick: load }, busy ? "Generating…" : "Regenerate")),
        msg ? h('div', { className: msg.err ? 'rt-err' : 'rt-foot' }, msg.err || msg.ok) : null,
        err ? h('div', { className: 'rt-err' }, err) : null,
        gapItems.length
          ? h('details', {
              className: 'rt-rep-gaps',
              style: { margin: '0 0 8px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 6, padding: '6px 8px' },
            },
              h('summary', { style: { cursor: 'pointer', fontWeight: 600 } },
                "Reproduction gaps " + gapItems.length + " items (click to see what to add)"),
              h('div', { style: { marginTop: 6, maxHeight: 220, overflow: 'auto' } },
                gapPreview,
                gapItems.length > 12
                  ? h('div', { className: 'rt-foot' }, "Only the first 12 items are listed; see the cards below and the exported report for the rest.")
                  : null))
          : h('div', { className: 'rt-foot', style: { marginBottom: 6 } }, "Reproduction material complete: every entry has steps/commands or a raw request."),
        h('div', { className: 'rt-body', style: { overflow: 'auto' } },
          h('details', { className: 'rt-rep-full', style: { margin: '0 0 10px' } },
            h('summary', { className: 'rt-rep-trace-head', style: { cursor: 'pointer', fontWeight: 600 } },
              "Detailed report (asset proof / score summary / credential summary / scoring item reproduction)"),
            h('div', { className: 'rt-rep-full-body' },
              h('div', { className: 'rt-rep-full-head' },
                h('span', { style: { fontWeight: 600 } }, "Detailed report · fullscreen preview"),
                h('div', { className: 'rt-spacer' }),
                h('button', {
                  className: 'rt-btn',
                  onClick: (e) => {
                    const d = e.currentTarget.closest('details')
                    if (d) d.open = false
                  },
                }, "Close")),
              h('div', { className: 'rt-foot', style: { padding: '4px 0' } },
                "This is the same Markdown as the download/export; view screenshots in the card view or export bundle."),
              h(Markdown, { className: 'rt-markdown', text: fullText }))),
          stages.length
            ? h('div', { className: 'rt-rep-list' },
                h('div', { className: 'rt-rep-tools' },
                  h('button', { className: 'rt-btn', onClick: () => collapse.setAll(stages.map((s) => 'st:' + s.code), true) }, "Expand all"),
                  h('button', { className: 'rt-btn', onClick: () => collapse.setAll(stages.map((s) => 'st:' + s.code), false) }, "Collapse all")),
                stages.map((st) => {
                  const open = collapse.isOpen('st:' + st.code, false)
                  const toggle = collapse.toggle('st:' + st.code, false)
                  return h('div', { key: 'g' + st.code, className: 'rt-rep-group' },
                    h('div', {
                      className: 'rt-rep-stage', role: 'button', tabIndex: 0,
                      style: { borderLeftColor: st.color },
                      'aria-expanded': open ? 'true' : 'false',
                      onClick: toggle,
                      onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(e) } },
                    },
                      h('span', { className: 'rt-sec-caret' }, open ? '▾' : '▸'),
                      h('span', { className: 'rt-rep-no', style: { background: st.color } }, CIRCLED[st.ordinal - 1] || st.ordinal),
                      h('span', { className: 'rt-rep-stage-name' }, st.name),
                      h('span', { className: 'rt-rep-stage-n' }, st.items.length + " items"),
                      h('div', { className: 'rt-spacer' }),
                      h('span', { className: 'rt-rep-pts', style: { background: st.color + '22', color: st.color, borderColor: st.color + '66' } },
                        '+' + st.points + " pts"),
                      h('span', { className: 'rt-ap-cum' }, "Cumulative " + st.cumulative + " pts")),
                    open ? h('div', { className: 'rt-rep-body' }, st.items.map(card)) : null)
                }))
            : (data === null ? h('div', { className: 'rt-empty' }, "Loading…")
                : h('div', { className: 'rt-empty' },
                    h('div', null, "No deliverable results yet."),
                    h('div', { style: { marginTop: 6, fontSize: 12 } },
                      "This report only includes \"scored\" results; unscored vulnerabilities are excluded. After gaining a result, score it with redteam_score_hit (target asset + what was gained) and add redteam_http_evidence_add for reproduction.")))),
        h('div', { className: 'rt-foot' },
          h('span', null, "Scope: only scored results are included; downloaded/copied Markdown is organized as \"Asset proof → Score summary → Credential summary → Scoring item reproduction\"; credentials are masked by default")))
    }

    /* ---------------------------------------------------------- 攻击文件 */
    const FILE_KIND = { poc: 'POC', exp: 'EXP', script: "Script", wordlist: "Dictionary", other: "Other" }

    function AttackFilesTab(props) {
      const eng = props.engagement
      const refreshKey = props.refreshKey || 0
      const [folders, setFolders] = React.useState([])
      const [err, setErr] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const collapse = useCollapse('files:' + eng)
      const [detail, setDetail] = React.useState(null)

      const load = () => {
        if (!eng) return
        setBusy(true)
        api({ op: 'attackFiles', engagement: eng }).then((r) => {
          setBusy(false)
          if (!r || r.ok === false) { setErr((r && r.error) || "Failed to read"); return }
          setErr(null)
          setFolders(r.items || [])
        }, (e) => { setBusy(false); setErr(String((e && e.message) || e)) })
      }
      React.useEffect(load, [eng, refreshKey])

      const openFile = (f) => {
        if (detail && detail.id === f.id) { setDetail(null); return }
        setDetail(null)
        api({ op: 'readAttackFile', engagement: eng, id: f.id }).then((r) => {
          if (r && r.ok) setDetail(r)
          else setErr((r && r.error) || "Failed to read")
        }, (e) => setErr(String((e && e.message) || e)))
      }

      const rows = []
      for (const folder of folders) {
        const fKey = 'folder:' + folder.folder
        const fileNodes = []
        for (const f of folder.files) {
          fileNodes.push(h('div', {
            key: 'a' + f.id, className: 'rt-vrow', style: { gridTemplateColumns: '18px 1.2fr 60px 1.6fr', cursor: 'pointer' },
            role: 'button', tabIndex: 0,
            onClick: () => openFile(f),
            onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openFile(f) } },
          },
            h('span', { className: 'rt-sec-caret' }, detail && detail.id === f.id ? '▾' : '▸'),
            h('div', { className: 'rt-file-main' },
              h('div', { className: 'rt-mono rt-file-name' }, f.name),
              h('div', { className: 'rt-summary-muted rt-file-path', title: f.path || '' }, f.path || '—')),
            h('span', null, h('span', { className: 'rt-tag rt-tag-active' }, FILE_KIND[f.kind] || f.kind || '—')),
            h('span', { className: 'rt-file-desc', style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary)' }, title: f.description || '' }, f.description || '—')))
          if (!detail || detail.id !== f.id) continue
          fileNodes.push(h('div', {
            key: 'ad' + f.id, className: 'rt-vrow', style: { cursor: 'default', gridTemplateColumns: '1fr' },
          }, h('div', { className: 'rt-vdetail' },
            h(MetaBlock, { title: "File info", rows: [
              ["Name", h('span', { className: 'rt-mono' }, detail.name || '—')],
              ["Type", FILE_KIND[detail.kind] || detail.kind || '—'],
              ["Target", folder.target || '—'],
              ["Path", h('span', { className: 'rt-mono' }, detail.path || '—')],
              ["Effect", detail.evidence || '—'],
              ["Record", fmt(detail.created_at) + (detail.created_by ? ' · ' + detail.created_by : '')],
            ] }),
            h('div', { className: 'rt-summary-muted', style: { margin: '7px 0 3px' } }, "File content"),
            h('div', { className: 'rt-file-preview' },
              /\.md$/i.test(detail.name || detail.path || '')
                ? h(Markdown, {
                    className: 'rt-markdown rt-md-view', text: detail.content || "(empty)",
                    style: { border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 6, maxHeight: '40vh' },
                  })
                : h('pre', { className: 'rt-md', style: { border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 6, maxHeight: '40vh', padding: '10px 12px' } }, detail.content || "(empty)")))))
        }
        rows.push(h(Section, {
          key: 'sec:' + folder.folder, tone: 'folder', title: folder.folder + '/',
          count: folder.count + " files",
          open: collapse.isOpen(fKey, true), onToggle: collapse.toggle(fKey, true),
        }, fileNodes.length ? fileNodes : h('div', { className: 'rt-atest-meta' }, "(empty)")))
      }

      const total = folders.reduce((n, f) => n + f.count, 0)
      return h('div', { className: 'rt-main' },
        h('div', { className: 'rt-toolbar' },
          h('span', { style: { fontWeight: 600 } }, "Attack files"),
          h('span', { className: 'rt-tag' }, folders.length + " targets / " + total + " files"),
          h('div', { className: 'rt-spacer' }),
          h('button', { className: 'rt-btn', disabled: busy, onClick: load }, busy ? "Refreshing…" : "Refresh")),
        err ? h('div', { className: 'rt-err' }, err) : null,
        h('div', { className: 'rt-table' },
          rows,
          !folders.length ? h('div', { className: 'rt-empty' }, "No attack files yet (scripts/POC/EXP that worked appear here grouped by target folder)") : null),
        h('div', { className: 'rt-foot' }, h('span', null, "Directory: attack-files/<IP|URL host|C-block>/ | only files that actually worked are included")))
    }

    /* ---------------------------------------------------------- 知识库（POC/EXP，全局共享） */
    /**
     * 知识库页：打 Nday/1day 之前先在这里搜。检索框支持 CVE / 组件 / 关键字 / 正文关键词；
     * 命中就展开拿全文（可直接复制去用），没有就说明要去互联网找或自己搓，验证后回填。
     * 这里是**全局**的：不随靶标切换，一个靶标沉淀的通用 POC 后面所有靶标都能用。
     */
    const POC_KIND_LABEL = { poc: 'POC', exp: 'EXP', script: "Script", template: "Template", payload: "Payload" }
    const POC_SOURCE_LABEL = { web: "Internet", self: "Hand-crafted", manual: "Manual", 'nuclei-template': "Nuclei templates", kb: "Knowledge base" }

    function KnowledgeTab(props) {
      const refreshKey = props.refreshKey || 0
      /* 当前靶标（面板当前选中，一般是会话绑定的那个）：知识库默认按它筛 */
      const curEng = props.engagement || ''
      const [data, setData] = React.useState(null)
      const [err, setErr] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [msg, setMsg] = React.useState(null)
      const [q, setQ] = React.useState('')
      const [kind, setKind] = React.useState('')
      const [category, setCategory] = React.useState('')
      const [engagement, setEngagement] = React.useState(curEng)
      const [assetTarget, setAssetTarget] = React.useState('')
      const [grouped, setGrouped] = React.useState(true)
      const [verifiedOnly, setVerifiedOnly] = React.useState(true)
      const [openId, setOpenId] = React.useState(null)
      const [detail, setDetail] = React.useState(null)
      const [detailBusy, setDetailBusy] = React.useState(false)

      const query = (over) => {
        const params = Object.assign({
          q: q.trim() || undefined,
          kind: kind || undefined,
          category: category || undefined,
          engagement: engagement || undefined,
          asset_target: assetTarget.trim() || undefined,
          verified: verifiedOnly || undefined,
        }, over || {})
        setBusy(true); setMsg(null)
        api(Object.assign({ op: 'pocSearch' }, params)).then((r) => {
          setBusy(false)
          if (!r || r.ok === false) { setErr((r && r.error) || "Failed to read"); return }
          setErr(null); setData(r)
        }, (e) => { setBusy(false); setErr(String((e && e.message) || e)) })
      }
      /* 首次进入与刷新键变化时拉数：有当前靶标就按它筛，没有才拉全量 */
      const engRef = React.useRef(curEng)
      React.useEffect(() => {
        query(engRef.current
          ? { q: undefined, kind: undefined, category: undefined, engagement: engRef.current, asset_target: undefined, verified: true }
          : { q: undefined, kind: undefined, category: undefined, engagement: undefined, asset_target: undefined, verified: true })
      }, [refreshKey])

      /* 换了靶标（用户切会话 / 面板换单位）→ 知识库跟着换筛选目标。
         只在靶标**真的变了**时动，否则刷新键一变就把用户手选的"全部来源靶标"冲掉。 */
      React.useEffect(() => {
        if (engRef.current === curEng) return
        engRef.current = curEng
        setEngagement(curEng)
        query({ engagement: curEng || undefined })
      }, [curEng])

      const open = (id) => {
        if (openId === id) { setOpenId(null); setDetail(null); return }
        setOpenId(id); setDetail(null); setDetailBusy(true)
        api({ op: 'pocGet', id: id }).then((r) => {
          setDetailBusy(false)
          if (!r || r.ok === false) { setMsg({ err: (r && r.error) || "Failed to read" }); return }
          setDetail(r)
        }, (e) => { setDetailBusy(false); setMsg({ err: String((e && e.message) || e) }) })
      }

      /* 同报告页：await 真实结果再提示 */
      const copy = (text, label) => copyWithFeedback(text, label, (okFlag, message) => {
        setMsg(okFlag ? { ok: message } : { err: message })
      })
      const useIt = (row) => {
        api({ op: 'pocUse', id: row.id, used_on: "Manually marked in console" }).then(() => {
          setMsg({ ok: "Recorded one reuse:" + row.title })
          query()
        }, (e) => setMsg({ err: String((e && e.message) || e) }))
      }

      const stats = (data && data.stats) || { total: 0, verified: 0, reused: 0, byKind: [], bySource: [] }
      const items = (data && data.items) || []
      const tpl = (data && data.templates) || { dir: null, total: 0, items: [] }
      const tplItems = tpl.items || []

      const card = (x) => {
        const isOpen = openId === x.id
        const d = isOpen && detail && detail.id === x.id ? detail : null
        return h('div', { key: 'p' + x.id, className: 'rt-kb' + (isOpen ? ' open' : '') },
          h('div', {
            className: 'rt-kb-head rt-kb-headline', role: 'button', tabIndex: 0, 'aria-expanded': isOpen ? 'true' : 'false',
            onClick: () => open(x.id),
            onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(x.id) } },
          },
            h('span', { className: 'rt-sec-caret' }, isOpen ? '▾' : '▸'),
            h('span', { className: 'rt-kb-kind k-' + (x.kind || 'poc') }, POC_KIND_LABEL[x.kind] || x.kind || 'POC'),
            h('div', { className: 'rt-kb-headline-main' },
              h('span', { className: 'rt-kb-title2' }, x.title),
              x.cve ? h('span', { className: 'rt-tag rt-tag-passive' }, x.cve) : null,
              x.component ? h('span', { className: 'rt-tag' }, x.component) : null,
              x.verified === 1
                ? h('span', { className: 'rt-tag rt-tag-live' }, "Verified")
                : h('span', { className: 'rt-tag rt-tag-warn' }, "Unverified")),
            h('div', { className: 'rt-spacer' }),
            h('span', { className: 'rt-tag' }, POC_SOURCE_LABEL[x.source] || x.source || '—'),
            x.hit_count ? h('span', { className: 'rt-tag' }, "Reused " + x.hit_count) : null),
          h('div', { className: 'rt-kb-summary' },
            h('div', { className: 'rt-kb-summary-line' },
              x.category ? h('span', { className: 'rt-tag rt-tag-passive' }, POC_CAT_NAME[x.category] || x.category) : null,
              x.versions ? h('span', { className: 'rt-tag' }, "Impact " + x.versions) : null,
              x.language ? h('span', { className: 'rt-tag' }, x.language) : null,
              x.tags ? h('span', { className: 'rt-summary-muted' }, x.tags) : null),
            h('div', { className: 'rt-summary-muted' },
              [x.engagement_name || x.engagement_id ? "Source target " + (x.engagement_name || x.engagement_id) : null,
                x.asset_target ? "Assets " + x.asset_target : null,
                x.found_by_agent ? "Role " + (ROLE_LABEL[x.found_by_agent] || x.found_by_agent) : null,
                "Created " + fmt(x.created_at)].filter(Boolean).join(' · ')),
            x.source_url ? h('div', { className: 'rt-kb-source-line' },
              "Source ", h('a', { className: 'rt-link', href: x.source_url, target: '_blank', rel: 'noreferrer', title: x.source_url }, x.source_url)) : null),
          isOpen
            ? h('div', { className: 'rt-kb-body' },
                detailBusy && !d ? h('div', { className: 'rt-empty' }, "Reading…") : null,
                d ? h('div', null,
                  h(MetaBlock, { title: "Usage & notes", rows: [
                    ["Usage", d.usage ? h('pre', { className: 'rt-raw-pre', style: { maxHeight: 120 } }, d.usage) : '—'],
                    ["Notes", d.description || '—'],
                    ["Verification evidence", d.verified_note || '—'],
                    ["Recently used", d.used_on || '—'],
                    ["Stored", d.path ? h('span', { className: 'rt-mono' }, d.path) : '—'],
                    ["Source link", d.source_url || '—'],
                  ] }),
                  h('div', { className: 'rt-kb-actions' },
                    h('button', { className: 'rt-btn', disabled: !d.content, onClick: () => copy(d.content || '', "POC body") }, "Copy body"),
                    h('button', { className: 'rt-btn', onClick: () => useIt(x) }, "Record one reuse"),
                    d.source_url ? h('button', { className: 'rt-btn', onClick: () => copy(d.source_url, "Source link") }, "Copy source") : null),
                  d.content
                    ? h(RawFold, { label: "Expand POC body (" + d.content.length + " chars)", text: d.content.length > 12000 ? d.content.slice(0, 12000) + "\n…(truncated; see the saved file for full content)" : d.content })
                    : h('div', { className: 'rt-empty' }, "This entry has only metadata and no body — after getting the body, fill it in with redteam_poc_update"))
                : null)
            : null)
      }

      return h('div', { className: 'rt-main' },
        h('div', { className: 'rt-toolbar' },
          h('span', { style: { fontWeight: 600 } }, "Knowledge base · POC / EXP"),
          h('input', {
            className: 'rt-input', style: { flex: '1 1 150px', minWidth: 120 },
            placeholder: "Search CVE / component / keyword", value: q,
            onChange: (e) => setQ(e.target.value),
            onKeyDown: (e) => { if (e.key === 'Enter') query() },
          }),
          h('button', { className: 'rt-btn rt-btn-primary', disabled: busy, onClick: () => query() }, busy ? "Searching…" : "Search"),
          h('span', { className: 'rt-tag' }, stats.total + " entries"),
          h('span', { className: 'rt-tag rt-tag-live' }, "Verified " + stats.verified),
          h('span', { className: 'rt-tag' }, "Total reused " + (stats.reused || 0)),
          (stats.uncategorized || 0) > 0 && (stats.uncategorized || 0) !== stats.total
            ? h('span', { className: 'rt-tag rt-tag-warn', title: "These entries are uncategorized: have the agent tag them with redteam_poc_add's category parameter when backfilling" }, "Uncategorized " + stats.uncategorized)
            : null,
          tpl.total ? h('span', { className: 'rt-tag rt-tag-passive' }, "Local templates " + tpl.total) : null,
          /* 当前筛选来源：跟随会话时点明是哪个靶标，并给一键回到全库 */
          engagement
            ? h('span', {
                className: 'rt-tag rt-tag-live',
                title: "Show only weapons collected for this target (follows the current session); click again to return to the full library",
                onClick: () => { setEngagement(''); query({ engagement: undefined }) },
              }, "Source target " + engagement + ' ✕')
            : h('span', { className: 'rt-tag rt-tag-passive', title: "Currently showing the knowledge base for all targets; once the panel follows a session it filters to the matching unit" }, "Shared library"),
          h('div', { className: 'rt-spacer' }),
          h('button', { className: 'rt-btn' + (grouped ? ' rt-btn-primary' : ''), title: "Grouped by category / flat view", onClick: () => setGrouped(!grouped) }, grouped ? "Grouped by category" : "Flat view"),
          h('button', { className: 'rt-btn', disabled: busy, onClick: () => query() }, busy ? "Searching…" : "Refresh")),
        /* 归类总览：点一下就是按该类筛选，一眼看清"哪类武器攒了多少、哪类还是空的" */
        h('div', { className: 'rt-kb-cats' },
          (stats.byCategory || []).filter((c) => c.n > 0).map((c) => h('span', {
            key: c.code,
            className: 'rt-concl-i' + (category === c.code ? ' on' : ''),
            title: c.hint || ("Filter:" + (POC_CAT_NAME[c.code] || c.code)),
            onClick: () => {
              const next = category === c.code ? '' : c.code
              setCategory(next)
              query({ category: next || undefined })
            },
          },
            h('b', null, String(c.n || 0)),
            h('span', null, (POC_CAT_NAME[c.code] || c.code) + (c.verified ? " (verified " + c.verified + ")" : ''))))),
        h('div', { className: 'rt-kb-filter' },
          h('input', {
            className: 'rt-input', style: { flex: 1, minWidth: 140 }, placeholder: "Search CVE / component / keyword (body is searched too)",
            value: q, onChange: (e) => setQ(e.target.value),
            onKeyDown: (e) => { if (e.key === 'Enter') query() },
          }),
          h('select', { className: 'rt-input', style: { maxWidth: 120 }, value: category, onChange: (e) => { setCategory(e.target.value); query({ category: e.target.value || undefined }) } },
            h('option', { value: '' }, "All categories"),
            POC_CAT_ORDER.map((k) => h('option', { key: k, value: k }, POC_CAT_NAME[k]))),
          /* 来源靶标 20+ 个，select 下拉太长：改成可输入 + datalist，支持前缀搜索。
             选中/输入后按回车或点「检索」生效，避免每敲一个字就发一次请求。 */
          h('input', {
            className: 'rt-input', style: { maxWidth: 160 }, list: 'rt-kb-engs',
            placeholder: "Source target (searchable)", value: engagement,
            title: "Type a unit name to filter, press Enter or click \"Search\"; clear = all sources",
            onChange: (e) => setEngagement(e.target.value),
            onKeyDown: (e) => { if (e.key === 'Enter') query({ engagement: engagement || undefined }) },
          }),
          h('datalist', { id: 'rt-kb-engs' },
            h('option', { value: '' }, "All source targets"),
            (engagement && !(stats.byEngagement || []).some((e) => e.engagement === engagement)
              ? [h('option', { key: '__cur', value: engagement }, engagement + "(0)")]
              : []),
            (stats.byEngagement || []).map((e) => h('option', { key: e.engagement, value: e.engagement }, e.engagement + "(" + e.n + ")"))),
          h('input', {
            className: 'rt-input', style: { width: 120 }, placeholder: "Discovered asset filter",
            value: assetTarget, onChange: (e) => setAssetTarget(e.target.value),
            onKeyDown: (e) => { if (e.key === 'Enter') query() },
          }),
          h('select', { className: 'rt-input', style: { maxWidth: 110 }, value: kind, onChange: (e) => { setKind(e.target.value); query({ kind: e.target.value || undefined }) } },
            h('option', { value: '' }, "All types"),
            Object.keys(POC_KIND_LABEL).map((k) => h('option', { key: k, value: k }, POC_KIND_LABEL[k]))),
          h('label', { className: 'rt-kb-check' },
            h('input', { type: 'checkbox', checked: verifiedOnly, onChange: (e) => { setVerifiedOnly(e.target.checked); query({ verified: e.target.checked || undefined }) } }),
            "Show only verified"),
          h('button', { className: 'rt-btn rt-btn-primary', onClick: () => query() }, "Search")),
        msg ? h('div', { className: msg.err ? 'rt-err' : 'rt-foot' }, msg.err || msg.ok) : null,
        err ? h('div', { className: 'rt-err' },
          /engagement required|unknown op/i.test(err)
            /* 老 host 还没有知识库接口：讲清怎么恢复，别让人对着 "engagement required" 发懵 */
            ? "The knowledge base API is provided by the host side; the current dsh web is still an old process — restart dsh web (dsh-restart) and refresh the page."
            : err) : null,
        h('div', { className: 'rt-table' },
          (() => {
            if (!grouped) return items.map(card)
            /* 分组渲染：按内置归类顺序，未知归类挂到末尾的「其它」 */
            const buckets = new Map()
            for (const x of items) {
              const code = POC_CAT_NAME[x.category] ? x.category : 'other'
              if (!buckets.has(code)) buckets.set(code, [])
              buckets.get(code).push(x)
            }
            const order = POC_CAT_ORDER.filter((c) => buckets.has(c))
            for (const code of buckets.keys()) if (!order.includes(code)) order.push(code)
            const out = []
            for (const code of order) {
              const list = buckets.get(code)
              out.push(h('div', { key: 'g' + code, className: 'rt-kb-cat' },
                h('span', { className: 'rt-kb-cat-name' }, POC_CAT_NAME[code] || code),
                h('span', { className: 'rt-tag' }, list.length + " entries"),
                h('span', { className: 'rt-tag rt-tag-live' }, "Verified " + list.filter((x) => x.verified === 1).length),
                h('span', { className: 'rt-spacer' }),
                h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } },
                  "Recently created " + fmt(list.map((x) => x.created_at).filter(Boolean).sort().pop()))))
              for (const x of list) out.push(card(x))
            }
            return out
          })(),
          tplItems.length
            ? h('div', { className: 'rt-kb-tpl' },
                h('div', { className: 'rt-ap-sub' },
                  "Local nuclei template hit · " + tplItems.length + " entries (directly `nuclei -t <template path>`)"),
                tplItems.map((t, i) => h('div', { key: 't' + i, className: 'rt-kb-tpl-row' },
                  h('span', { className: 'rt-tag' }, t.severity || '—'),
                  h('span', { className: 'rt-mono rt-kb-tpl-path', title: t.path }, t.path),
                  h('span', { className: 'rt-kb-tpl-name', title: t.name }, t.name || ''),
                  h('button', {
                    className: 'rt-btn', style: { padding: '0 6px', fontSize: 10.5 },
                    onClick: () => copy('nuclei -t ' + t.path + " -u <target>", "Template command"),
                  }, "Copy command"))),
                tpl.dir ? h('div', { className: 'rt-foot' }, h('span', null, "Template directory:" + tpl.dir)) : null)
            : null,
          data === null ? h('div', { className: 'rt-empty' }, "Loading…") : null,
          data !== null && !items.length && !tplItems.length
            ? h('div', { className: 'rt-empty' },
                h('div', null, q || kind || verifiedOnly ? "No hits: try another keyword, or find it online / hand-craft it and backfill." : "The knowledge base is empty."),
                h('div', { style: { marginTop: 6, fontSize: 12 } },
                  "Standard order for Nday/1day: ① search here first with redteam_poc_search (also searches the local nuclei template library) → ② if nothing, search the internet (web_search / GitHub / ExploitDB / vendor advisories) or hand-craft it → ③ once verified on the real target, backfill with redteam_poc_add so later targets can use it directly."))
            : null),
        h('div', { className: 'rt-foot' },
          h('span', null, "Globally shared (across targets) | Storage: pocs/<code>/ | Only general reusable POC/EXP; target-specific scripts go in \"Attack files\"")))
    }

    /* ---------------------------------------------------------- 得分目标 */
    function ScoreTab(props) {
      const eng = props.engagement
      const refreshKey = props.refreshKey || 0
      const [data, setData] = React.useState(null)
      const [err, setErr] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [openId, setOpenId] = React.useState(null)
      const [scoreView, setScoreView] = React.useState('achieved')
      const [form, setForm] = React.useState(null)
      const [msg, setMsg] = React.useState(null)

      const load = () => {
        if (!eng) return
        setBusy(true)
        api({ op: 'scores', engagement: eng }).then((r) => {
          setBusy(false)
          if (!r || r.ok === false) { setErr((r && r.error) || "Failed to read"); return }
          setErr(null)
          setData(r)
        }, (e) => { setBusy(false); setErr(String((e && e.message) || e)) })
      }
      React.useEffect(load, [eng, refreshKey])

      /* builtin 要一路带到表单：内置得分点的分值/名称/口径由《得分规则》锁定，
         界面必须把输入框置灰并说明原因 —— 以前是「能改、提示已保存、刷新后变回去」，
         用户以为是 bug。 */
      const startEdit = (p) => setForm({
        id: p.id, name: p.name, category: p.category || '', points: p.points,
        description: p.description || '', enabled: p.enabled, builtin: p.builtin === true,
        src: p.src, cap: p.cap, rule: p.rule,
      })
      const startNew = () => { setForm({ name: '', category: '', points: 10, description: '', enabled: true, builtin: false }); setMsg(null) }
      const setField = (k, v) => setForm((f) => Object.assign({}, f, { [k]: v }))

      const save = () => {
        if (!form || !form.name) { setMsg({ err: "Name cannot be empty" }); return }
        setBusy(true)
        setMsg(null)
        api({ op: 'saveScorePoint', engagement: eng, point: form }).then((r) => {
          setBusy(false)
          if (!r || r.ok === false) { setMsg({ err: (r && r.error) || "Save failed" }); return }
          /* overridden === false 表示后端**没有采纳**提交的分值（内置点由规则锁定）。
             这时不能笼统说「已保存」 —— 那句话会让用户以为分值改成功了。 */
          if (r.overridden === false) {
            setMsg({ err: "Saved \"Enable/Disable\". Points unchanged: this is a built-in scoring item shipped with the Scoring Rules,"
              + "Points / cap / scoring basis are locked by the rules (a rule's cap accumulates across all items in its group,"
              + "changing points alone lets one hit consume the whole group cap). To customize points, use \"+ Add scoring item\"." })
          } else {
            setMsg({ ok: r.note || "Saved" })
          }
          setForm(null)
          load()
        }, (e) => { setBusy(false); setMsg({ err: String((e && e.message) || e) }) })
      }
      const remove = () => {
        if (!form || !form.id) { setForm(null); return }
        setBusy(true)
        setMsg(null)
        api({ op: 'deleteScorePoint', engagement: eng, id: form.id }).then((r) => {
          setBusy(false)
          if (!r || r.ok === false) { setMsg({ err: (r && r.error) || "Delete failed" }); return }
          setMsg({ ok: "Deleted" })
          setForm(null)
          setOpenId(null)
          load()
        }, (e) => { setBusy(false); setMsg({ err: String((e && e.message) || e) }) })
      }

      const summary = (data && data.summary) || { achievedPoints: 0, pointCount: 0, hitPointCount: 0, hitCount: 0, selfCreatedHits: 0, serviceCappedHits: 0 }
      const items = (data && data.items) || []

      /* 按合并版的 8 个类别分组渲染（后端 ruleGroups 已排好序、组内按分值升序）。
         兼容：后端没给 ruleGroups（老 host）时退回平铺。 */
      const groups = (data && data.ruleGroups && data.ruleGroups.length)
        ? data.ruleGroups
        : [{ key: 'all', name: '', capSum: 0, points: 0, counted: 0, tiers: items }]
      /* 红队用户先看"还差什么高分"，不是按分值从低到高读规则文档：
         未拿满（cap 未到顶）优先，按分值从高到低；已拿满的沉底。 */
      const tierFull = (p) => p.cap > 0 && (Number(p.cap_used) || 0) >= Number(p.cap)
      const tierAchieved = (p) => (Array.isArray(p.hits) && p.hits.length > 0)
        || (Number(p.earned) || 0) > 0 || (Number(p.counted) || 0) > 0
      const scoreRank = (p) => (tierFull(p) ? 1 : 0)
      const scoreCmp = (a, b) => scoreRank(a) - scoreRank(b)
        || (Number(b.points) || 0) - (Number(a.points) || 0)
        || (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0)
      const orderedGroups = groups.map((g) => Object.assign({}, g, {
        tiers: g.tiers.slice().sort(scoreCmp),
      }))
      /* 类别也按“最高未拿满分值”排：否则用户仍要先翻过 50 分的一般系统才看到 1000 分的大数据。
         已全部拿满的类别沉底；同档按组内最高分值降序。 */
      const groupGap = (g) => (g.tiers.some((p) => !tierFull(p)) ? 0 : 1)
      const groupMax = (g) => g.tiers.reduce((m, p) => Math.max(m, Number(p.points) || 0), 0)
      orderedGroups.sort((a, b) => groupGap(a) - groupGap(b) || groupMax(b) - groupMax(a))
      /* 默认只给 Top 8 未拿满缺口；完整 25 项点「显示全部」。
         长名称只取“/”前的短名，完整名称放 title。 */
      const shortName = (name) => {
        const base = String(name || '').split(' / ')[0]
        return base.length > 22 ? base.slice(0, 22) + '…' : base
      }
      const gapGroups = []
      let gapLeft = 8
      for (const g of orderedGroups) {
        const tiers = g.tiers.filter((p) => !tierFull(p))
        if (!tiers.length) continue
        const take = tiers.slice(0, gapLeft)
        gapGroups.push(Object.assign({}, g, { tiers: take }))
        gapLeft -= take.length
        if (gapLeft <= 0) break
      }
      /* 默认看“已经得分”的项目；高分缺口/完整列表保留切换。 */
      const achievedGroups = orderedGroups
        .map((g) => Object.assign({}, g, { tiers: g.tiers.filter(tierAchieved) }))
        .filter((g) => g.tiers.length > 0)
      const displayGroups = scoreView === 'achieved'
        ? achievedGroups
        : scoreView === 'gap'
          ? gapGroups
          : orderedGroups
      const rows = []
      for (const g of displayGroups) {
        if (g.name) {
          rows.push(h('div', { key: 'g-' + g.key, className: 'rt-score-group' },
            h('span', null, g.name),
            h('span', { className: 'rt-sg-sub' },
              g.tiers.length + " items"
              + (g.capSum > 0 ? " · caps are independent and do not accumulate across items" : '')),
            h('div', { className: 'rt-spacer' }),
            g.points > 0
              ? h('span', { className: 'rt-tag rt-tag-active' }, '+' + g.points + " pts")
              : null))
        }
        for (const p of g.tiers) {
        const achieved = p.hits.length > 0
        const open = openId === p.id
        rows.push(h('div', {
          key: 'sp' + p.id, className: 'rt-score-row', role: 'button', tabIndex: 0,
          onClick: () => setOpenId(open ? null : p.id),
          onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpenId(open ? null : p.id) } },
        },
          h('span', { className: 'rt-sec-caret' }, open ? '▾' : '▸'),
          h('span', null, h('span', {
            className: achieved ? 'rt-pri rt-pri-high' : 'rt-pri rt-pri-low',
            style: achieved ? {} : { background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-secondary)' },
          }, p.points + "pts")),
          h('span', { title: p.name + (p.description ? '\n' + p.description : '') },
            shortName(p.name)),
          /* 命中与上限：这一条计入几次、上限用了多少（G3 各项上限独立，到顶就不再累计） */
          h('span', { title: p.capped > 0
            ? "Counted " + p.counted + " times, plus " + p.capped + " entries due to \"" + (p.scope_label || "Scoring basis") + "\" or cap reached, not scored"
            : (p.scope_label || '') },
            h('span', { className: 'rt-sec-count' }, p.hits.length > 0 ? p.counted + " hits" : "No hit"),
            p.cap > 0
              ? h('span', { className: 'rt-scope' }, " Rule used " + (p.cap_used === null ? 0 : p.cap_used) + '/' + p.cap)
              : null),
          h('span', { style: { textAlign: 'right' } }, p.earned > 0
            ? h('span', { className: 'rt-tag rt-tag-active' }, '+' + p.earned + " pts")
            : h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, '—'))))
        if (!open) continue
        /* 命中记录：一行一条 —— 第一行给"序号 + 资产 + 时间 + 复制"，内容另起一行自适应换行 */
        const hitNodes = p.hits.map((hh, hi) => {
          const counted = hh.counted !== false && hh.self_created !== true && hh.capped !== true
          const points = Number(hh.points) || 0
          const meta = []
          if (hh.service) meta.push("Service " + hh.service + (hh.port ? ':' + hh.port : ''))
          if (hh.recorded_at) meta.push("Records " + fmt(hh.recorded_at))
          if (hh.recorded_by) meta.push('by ' + hh.recorded_by)
          if (hh.step_id) meta.push("Step " + hh.step_id)
          if (hh.shot_count) meta.push("Screenshots " + hh.shot_count)
          const detailLines = []
          if (hh.capped_reason) detailLines.push("Not scored because:" + hh.capped_reason)
          if (hh.multiplier && Number(hh.multiplier) > 1) detailLines.push("Score multiplier: ×" + hh.multiplier)
          if (hh.boundary_evidence) detailLines.push("Boundary evidence:" + hh.boundary_evidence)
          if (hh.note) detailLines.push("Notes:" + hh.note)
          return h('div', {
            key: 'h' + hh.id,
            className: 'rt-hit-card '
              + (hh.self_created ? 'self-created ' : '') + (hh.capped ? 'capped ' : '') + (counted ? 'counted' : ''),
          },
            h('div', { className: 'rt-hit-card-head' },
              h('span', { className: 'rt-hit-card-title', title: hh.target || hh.asset_ip || '' },
                '#' + (hi + 1) + ' ' + (hh.asset_ip || hh.target || "No asset specified")),
              h('span', { className: 'rt-hit-card-points' + (counted ? '' : ' zero') },
                (counted ? '+' : '') + points + " pts"),
              hh.self_created ? h('span', { className: 'rt-tag rt-tag-warn', title: "Self-registered/self-created accounts don't count as scoring privilege; process records only" }, "Self-built · not scored") : null,
              hh.capped ? h('span', { className: 'rt-tag rt-tag-warn', title: hh.capped_reason || "Only the highest-point entry counts per asset+port; this one is not scored" },
                "Service maxed out · not scored" + (hh.service ? "(" + hh.service + ")" : '')) : null,
              h('div', { className: 'rt-spacer' }),
              h('button', {
                className: 'rt-btn', style: { padding: '0 5px', fontSize: 10.5 }, title: "Copy this entry",
                onClick: (e) => { e.stopPropagation(); copyText((hh.asset_ip || hh.target || '') + '  ' + (hh.evidence || '')) },
              }, "Copy")),
            hh.evidence
              ? h(ClampText, { text: hh.evidence, lines: 2, className: 'rt-hit-card-evidence' })
              : h('div', { className: 'rt-hit-card-evidence rt-summary-muted' }, "Account/password or result not filled"),
            meta.length ? h('div', { className: 'rt-hit-card-meta' }, meta.join(' · ')) : null,
            detailLines.length || hh.evidence
              ? h(RawFold, { label: "Expand full evidence / verdict", text: [hh.evidence, detailLines.join('\n')].filter(Boolean).join('\n\n') })
              : null)
        })
        rows.push(h('div', {
          key: 'spd' + p.id, className: 'rt-score-row',
          style: { cursor: 'default', gridTemplateColumns: '1fr' },
        }, h('div', { className: 'rt-score-detail' },
          p.description ? h('div', { className: 'rt-kv' }, h('b', null, "Scoring conditions"), h('span', null, p.description)) : null,
          h('div', { className: 'rt-kv' }, h('b', null, "Status"),
            h('span', null, (p.enabled ? "Enabled" : "Disabled") + ' · ' + p.points + " pts/hit · hits " + p.hits.length +
              " times = " + p.earned + " pts" + (p.self_created ? " (plus " + p.self_created + " self-built ones are not scored)" : '') +
              (p.capped ? " (plus " + p.capped + " duplicate hits on the same service are not scored)" : ''))),
          p.capped
            ? h('div', { className: 'rt-kv' }, h('b', null, "Service capped"),
                h('span', null, p.service_summary + "; account and database privileges count only once per \"same asset, same port\"; getting the highest-privilege account maxes out that service"))
            : null,
          p.hits.length
            ? h('div', null,
                h(ShotStrip, { eng: eng, shots: p.shots, total: p.shot_total,
                  title: "Evidence screenshots · " + (p.shot_total || (p.shots || []).length) + " images" }),
                h('div', { className: 'rt-section', style: { padding: '6px 0 0' } },
                  "Hit records · " + p.hits.length + " (only assets and account passwords are recorded; see the report for detailed reproduction)"),
                h('div', { className: 'rt-hits' }, hitNodes))
            : h('div', { className: 'rt-kv' }, h('b', null, "Hit records"),
                h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } },
                  "None yet — after gaining a result, score it with redteam_score_hit: specify the target asset + the account/password or access gained")),
          h('div', { className: 'rt-actions' },
            h('button', { className: 'rt-btn', onClick: (e) => { e.stopPropagation(); startEdit(p) } }, "Edit")))))
        }
      }

      return h('div', { className: 'rt-main' },
        h('div', { className: 'rt-toolbar' },
          h('span', { style: { fontWeight: 600 } }, "Scoring target"),
          /* 只显示已拿下的总分，不显示目标分数、不显示进度条 */
          h('span', { style: { fontSize: 13, color: 'var(--dsw-alias-label-secondary)', marginLeft: 4 } }, "Total score"),
          h('span', { className: 'rt-total' }, String(summary.achievedPoints)),
          h('span', { style: { fontSize: 13, color: 'var(--dsw-alias-label-secondary)' } }, "pts"),
          h('span', { className: 'rt-tag' }, summary.pointCount + " scoring items"),
          h('span', { className: 'rt-tag' }, "Hits " + summary.countedHits + " times"),
          summary.selfCreatedHits
            ? h('span', {
                className: 'rt-tag rt-tag-warn',
                title: "Accounts you registered/created yourself don't count as scoring privilege; they are process records only (not scored, don't consume caps, excluded from the report)",
              }, "Self-built, not scored " + summary.selfCreatedHits)
            : null,
          summary.serviceCappedHits
            ? h('span', {
                className: 'rt-tag rt-tag-warn',
                title: "Account and database privileges count once per \"same asset, same port\": this service is maxed out, so these duplicate hits aren't scored (recorded for traceability only)",
              }, "Service maxed out, not scored " + summary.serviceCappedHits)
            : null,
          h('div', { className: 'rt-spacer' }),
          h('div', { style: { display: 'flex', gap: 4, alignItems: 'center' } },
            h('button', {
              className: 'rt-btn' + (scoreView === 'achieved' ? ' rt-btn-primary' : ''),
              title: "Show only scored items",
              onClick: () => setScoreView('achieved'),
            }, "Scored" + (summary.hitPointCount ? ' ' + summary.hitPointCount : '')),
            h('button', {
              className: 'rt-btn' + (scoreView === 'gap' ? ' rt-btn-primary' : ''),
              title: "Show only not-yet-maxed high-value gaps (top 8)",
              onClick: () => setScoreView('gap'),
            }, "High-value gaps"),
            h('button', {
              className: 'rt-btn' + (scoreView === 'all' ? ' rt-btn-primary' : ''),
              title: "Show all " + items.length + " scoring items",
              onClick: () => setScoreView('all'),
            }, "All " + items.length)),
          h('button', { className: 'rt-btn', onClick: startNew }, "+ Add scoring item"),
          h('button', { className: 'rt-btn', disabled: busy, onClick: load }, busy ? "Refreshing…" : "Refresh")),
        msg ? h('div', { className: msg.err ? 'rt-err' : 'rt-foot' }, msg.err || msg.ok) : null,
        err ? h('div', { className: 'rt-err' }, err) : null,
        form ? h('div', { className: 'rt-pane', style: { flex: 'none', borderBottom: '1px solid var(--dsw-alias-border-l1)' } },
          /* 内置得分点（builtin）：分值 / 名称 / 分类由《得分规则》锁定，输入框置灰。
             可改的只有「启用 / 停用」。这样界面上就不会再出现「改完提示已保存、刷新变回去」的困惑。 */
          form.builtin
            ? h('div', { className: 'rt-hint', style: { marginBottom: 8 } },
                h('b', null, "Built-in scoring items (from \"Breach & Intrusion Scoring Rules (merged)\")"),
                h('div', { style: { marginTop: 3 } },
                  "Points, cap, scoring basis, and name are locked by the rules — a rule's cap accumulates across all items in its group,"
                  + "Changing points alone lets one hit consume the whole group cap. Here you can toggle \"Enable / Disable\";"
                  + "To customize points, go back to the previous screen and click \"+ Add scoring item\"."),
                form.src !== null && form.src !== undefined
                  ? h('div', { style: { marginTop: 3, color: 'var(--dsw-alias-label-secondary)' } },
                      "Rule source No. " + form.src + (form.rule ? " · Cap group rule=" + form.rule : '')
                      + (form.cap > 0 ? " · Cap " + form.cap + " pts" : " · No cap"))
                  : null)
            : null,
          h('div', { className: 'rt-score-form' },
            h('input', {
              className: 'rt-input', placeholder: "Name (required)", value: form.name,
              readOnly: form.builtin === true,
              title: form.builtin ? "Built-in scoring item name is locked by the rules" : '',
              onChange: (e) => setField('name', e.target.value),
            }),
            h('input', {
              className: 'rt-input', placeholder: "Category, e.g. Account privilege", value: form.category,
              readOnly: form.builtin === true,
              title: form.builtin ? "Built-in scoring item category is locked by the rules (determines which panel group it belongs to)" : '',
              onChange: (e) => setField('category', e.target.value),
            }),
            h('input', {
              className: 'rt-input', type: 'number', placeholder: "Points per hit",
              readOnly: form.builtin === true,
              title: form.builtin
                ? "Built-in scoring item points are locked by the Scoring Rules and cannot be changed here"
                : "Points per hit for this category; each hit adds this many points (subject to this rule's cap)",
              value: form.points, onChange: (e) => setField('points', Number(e.target.value)),
            }),
            h('select', { className: 'rt-input', value: form.enabled ? '1' : '0', onChange: (e) => setField('enabled', e.target.value === '1') },
              h('option', { value: '1' }, "Enabled"),
              h('option', { value: '0' }, "Disabled"))),
          h('input', {
            className: 'rt-input', style: { width: '100%', marginBottom: 6, boxSizing: 'border-box' },
            placeholder: "Scoring condition notes", value: form.description,
            readOnly: form.builtin === true,
            title: form.builtin ? "Built-in scoring item clause text is locked by the rules" : '',
            onChange: (e) => setField('description', e.target.value),
          }),
          h('div', { className: 'rt-actions' },
            h('button', { className: 'rt-btn rt-btn-primary', disabled: busy, onClick: save }, "Save"),
          form.id
            ? (form.builtin
                ? h('button', {
                    className: 'rt-btn', disabled: true,
                    title: "Built-in scoring items cannot be deleted: removing one leaves the panel missing a rule and the report missing a result category (and it will be restored on next start). To exclude it from scoring, use \"Disable\" instead.",
                  }, "Delete (built-in items cannot be deleted)")
                : h('button', { className: 'rt-btn', disabled: busy, onClick: remove }, "Delete"))
            : null,
            h('button', { className: 'rt-btn', onClick: () => setForm(null) }, "Cancel"))) : null,
        h('div', { className: 'rt-foot', style: { padding: '2px 12px 0' } },
          scoreView === 'achieved'
            ? (achievedGroups.length
                ? "By default shows only scored items (" + summary.hitPointCount + " items); switch between high-value gaps / full list."
                : "No scored items yet; switch to \"High-value gaps\" to see what to hit next.")
            : scoreView === 'gap'
              ? "Showing only the top 8 not-yet-maxed items; full " + items.length + " items, click \"All\"."
              : "Full " + items.length + " scoring items."),
        h('div', { className: 'rt-table' },
          h('div', { className: 'rt-score-row head' },
            h('span', null, ''), h('span', null, "Points"), h('span', null, scoreView === 'achieved' ? "Scored items" : scoreView === 'gap' ? "Not-yet-maxed high-value gaps" : "All scoring items"),
            h('span', null, "Hits / rule cap"), h('span', { style: { textAlign: 'right' } }, "Scored")),
          rows,
          !items.length ? h('div', { className: 'rt-empty' }, "No scoring items yet; click \"Add scoring item\" in the top-right") : null,
          items.length && !rows.length ? h('div', { className: 'rt-empty' }, scoreView === 'achieved' ? "No scored items yet; click \"High-value gaps\" to see next steps." : "No scoring items to show in the current view.") : null))
    }

    /* ---------------------------------------------------------- 折叠底座 */
    /**
     * 折叠状态按「页签 + 靶标」持久化到 localStorage，切页签/刷新后保持不变。
     * 只记录用户显式点过的键；没点过的用调用方给的默认值。
     */
    const COLLAPSE_KEY = 'rt-collapse:'
    const collapseLoad = (prefix) => {
      try {
        const raw = window.localStorage.getItem(COLLAPSE_KEY + prefix)
        const parsed = raw ? JSON.parse(raw) : null
        return parsed && typeof parsed === 'object' ? parsed : {}
      } catch (e) { return {} }
    }
    const collapseSave = (prefix, value) => {
      try { window.localStorage.setItem(COLLAPSE_KEY + prefix, JSON.stringify(value)) } catch (e) { /* 隐私模式等 */ }
    }

    /** 一个页签一个 hook：isOpen(key, defaultOpen) / toggle(key, defaultOpen) / setAll(keys, open) */
    function useCollapse(prefix) {
      const [state, setState] = React.useState(() => collapseLoad(prefix))
      React.useEffect(() => { setState(collapseLoad(prefix)) }, [prefix])
      const write = (next) => { collapseSave(prefix, next); setState(next) }
      const isOpen = (key, defaultOpen) => {
        const v = state[key]
        return v === undefined ? defaultOpen !== false : v === true
      }
      const toggle = (key, defaultOpen) => (e) => {
        if (e && e.stopPropagation) e.stopPropagation()
        write(Object.assign({}, state, { [key]: !isOpen(key, defaultOpen) }))
      }
      const setAll = (keys, open) => {
        const next = Object.assign({}, state)
        for (const k of keys) next[k] = open
        write(next)
      }
      return { isOpen: isOpen, toggle: toggle, setAll: setAll }
    }

    /**
     * 统一折叠头（L1）：▾ 固定在最左、标题加粗、计数紧跟、右侧放时间或操作，
     * 内容缩进 12px 并带一条竖引导线。always=true 表示"常显"（不可折叠）。
     */
    function Section(props) {
      const always = props.always === true
      const open = always || props.open === true
      const head = h('div', {
        className: 'rt-sec t-' + (props.tone || 'target') + (always ? ' flat' : ''),
        role: always ? undefined : 'button',
        tabIndex: always ? undefined : 0,
        'aria-expanded': always ? undefined : (open ? 'true' : 'false'),
        onClick: always ? undefined : props.onToggle,
        onKeyDown: always ? undefined : (e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (props.onToggle) props.onToggle(e) }
        },
      },
        h('span', { className: 'rt-sec-caret' }, always ? '▍' : (open ? '▾' : '▸')),
        props.title ? h('span', { className: 'rt-sec-title' }, props.title) : null,
        props.count !== undefined && props.count !== null ? h('span', { className: 'rt-sec-count' }, String(props.count)) : null,
        props.sub ? h('span', { className: 'rt-sec-sub' }, props.sub) : null,
        props.right ? h('span', { className: 'rt-sec-right' }, props.right) : null)
      return h('div', { className: 'rt-sec-wrap' }, head,
        open && props.children ? h('div', { className: 'rt-sec-body' }, props.children) : null)
    }

    /** 长文本折叠（L3）：固定预览高度 + 渐隐 + 展开/复制。 */
    function Clip(props) {
      const [open, setOpen] = React.useState(false)
      const text = String(props.text === undefined || props.text === null ? '' : props.text)
      if (text.trim() === '') return null
      return h('div', { className: 'rt-clip' + (open ? ' open' : '') },
        h('div', { className: 'rt-clip-head' },
          props.label ? h('span', { className: 'rt-clip-label' }, props.label) : null,
          h('div', { className: 'rt-spacer' }),
          h('button', {
            className: 'rt-btn', style: { padding: '0 6px', fontSize: 11 },
            onClick: (e) => { e.stopPropagation(); copyText(text) },
          }, "Copy"),
          h('button', {
            className: 'rt-btn', style: { padding: '0 6px', fontSize: 11 },
            onClick: (e) => { e.stopPropagation(); setOpen((v) => !v) },
          }, open ? "Collapse" : "Expand")),
        h('div', { className: 'rt-clip-body' }, text))
    }

    /* ---------------------------------------------------------- 当前测试（实时） */
    const TEST_STATUS_LABEL = {
      untested: "Untested", testing: "Testing", tested: "Tested",
      blocked: "Blocked", abandoned: "Abandoned", no_surface: "No attack surface",
    }

    /**
     * 当前测试页：agent 正在打哪台、打到哪一步、还有什么在排队。
     * 5 秒轮询自动刷新；三个区块可折叠，其中「正在测」始终完整展开。
     */
    function TestingTab(props) {
      const eng = props.engagement
      const refreshKey = props.refreshKey || 0
      const [data, setData] = React.useState(null)
      const [err, setErr] = React.useState(null)
      const [at, setAt] = React.useState(null)
      const [auto, setAuto] = React.useState(true)
      /* 折叠状态按「页签 + 靶标」记忆；正在测永远常显，不参与折叠 */
      const collapse = useCollapse('testing:' + eng)

      /* 5 秒轮询要有在途守卫：网络慢或后端卡住时，请求会越堆越多、
         而且旧响应回来会覆盖新状态（界面上表现为数字来回跳）。 */
      const inflight = React.useRef(false)
      const seq = React.useRef(0)
      const load = () => {
        if (!eng || inflight.current) return
        inflight.current = true
        const my = ++seq.current
        api({ op: 'activeTests', engagement: eng, limit: 20 }).then((r) => {
          if (my !== seq.current) return          /* 切了靶标：这条已经过期，丢掉 */
          if (!r || r.ok === false) { setErr((r && r.error) || "Failed to read"); return }
          setErr(null); setData(r); setAt(new Date())
        }, (e) => { if (my === seq.current) setErr(String((e && e.message) || e)) })
          .finally(() => { if (my === seq.current) inflight.current = false })
      }
      React.useEffect(() => { seq.current += 1; load() }, [eng, refreshKey])
      React.useEffect(() => {
        if (!eng || !auto) return undefined
        const timer = setInterval(load, 5000)
        return () => clearInterval(timer)
      }, [eng, auto, refreshKey])

      const testing = (data && data.testing) || []
      const recent = (data && data.recent) || []
      const queue = (data && data.queue) || []
      const stats = (data && data.stats) || {}

      /* 一台资产一张卡：一眼看清"打的是谁、打到哪、拿到什么" */
      const card = (a, past) => {
        const chips = []
        chips.push(h('span', { key: 'sc', className: 'rt-scope rt-scope-' + (a.scope === 'internal' ? 'internal' : 'external') },
          a.scope === 'internal' ? "Intranet" : "Internet"))
        if (a.segment_cidr) chips.push(h('span', { key: 'seg', className: 'rt-tag' }, a.segment_cidr))
        if (a.open_ports) chips.push(h('span', { key: 'p', className: 'rt-tag rt-tag-active' }, "Open " + a.open_ports + " ports"))
        if (a.vulns) chips.push(h('span', { key: 'v', className: 'rt-tag rt-tag-live' }, "Confirmed vulnerabilities " + a.vulns))
        if (a.webshells) chips.push(h('span', { key: 'w', className: 'rt-tag rt-tag-passive' }, 'WebShell ' + a.webshells))
        if (a.tunnels) chips.push(h('span', { key: 't', className: 'rt-tag rt-tag-passive' }, "Tunnel " + a.tunnels))
        if (a.priority) chips.push(h('span', { key: 'pr', className: 'rt-tag' }, "Easy " + a.priority))
        if (a.blocked_count) chips.push(h('span', { key: 'b', className: 'rt-tag', style: { color: '#ef4444', borderColor: '#ef444455' } }, "Blocked " + a.blocked_count + " times"))
        const noteLines = a.test_notes
          ? String(a.test_notes).split('\n').slice(-3).map((l) => (l.length > 240 ? l.slice(0, 240) + ' …' : l))
          : []
        return h('div', { key: 'at' + a.id, className: 'rt-atest' + (past ? ' past' : '') },
          h('div', { className: 'rt-atest-head' },
            past ? null : h('span', { className: 'rt-live-dot' }),
            h('span', { className: 'rt-atest-ip' }, a.ip),
            h('span', { className: 'rt-tag ' + (a.test_status === 'testing' ? 'rt-tag-live' : '') }, TEST_STATUS_LABEL[a.test_status] || a.test_status),
            h('div', { className: 'rt-spacer' }),
            h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } },
              fmt(a.test_updated_at) + (a.test_updated_by ? ' · ' + a.test_updated_by : ''))),
          chips.length ? h('div', null, chips) : null,
          a.test_surface ? h('div', { className: 'rt-atest-meta' }, "Test surface:" + a.test_surface) : null,
          a.potential ? h('div', { className: 'rt-atest-meta' }, "Expected score:" + a.potential) : null,
          noteLines.length ? h(Clip, { label: "Test records", text: noteLines.join('\n') }) : null)
      }


      const concl = (label, value, tone) => h('span', { key: label, className: 'rt-concl-i', style: { cursor: 'default' } },
        h('b', null, String(value || 0)), h('span', null, label))
      const conclusion = h('div', { className: 'rt-concl' },
        concl("Testing", stats.testing, 'live'),
        concl("To test", stats.untested, ''),
        concl("Tested", stats.tested, ''),
        concl("Abandon", (stats.abandoned || 0) + (stats.blocked || 0), ''),
        concl("No attack surface", stats.no_surface, ''),
        h('div', { className: 'rt-spacer' }),
        at ? h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } },
          "Updated " + at.toLocaleTimeString('zh-CN', { hour12: false })) : null,
        h('button', {
          className: 'rt-btn', style: { padding: '0 7px', fontSize: 11 }, title: "Expand recently active and to-test queue",
          onClick: () => collapse.setAll(['testing:' + eng, 'recent:' + eng, 'queue:' + eng], true),
        }, "Expand all"),
        h('button', {
          className: 'rt-btn', style: { padding: '0 7px', fontSize: 11 }, title: "Keep only testing",
          onClick: () => collapse.setAll(['testing:' + eng, 'recent:' + eng, 'queue:' + eng], false),
        }, "Collapse all"),
        h('button', {
          className: 'rt-btn' + (auto ? ' rt-btn-primary' : ''), style: { padding: '0 7px', fontSize: 11 },
          title: "Auto-refreshes every 5s", onClick: () => setAuto((x) => !x),
        }, auto ? "Live · 5s" : "Paused"),
        h('button', { className: 'rt-btn', style: { padding: '0 7px', fontSize: 11 }, onClick: load }, "Refresh"))

      const body = []
      /* 正在测：常显，完整展开（不可折叠） */
      body.push(h(Section, {
        key: 'testing', tone: 'test', title: "Testing",
        count: testing.length + " hosts",
        sub: testing.length ? "Agents are currently attacking these assets" : "Agents appear here in real time once they start testing an asset",
        open: collapse.isOpen('testing:' + eng, true),
        onToggle: collapse.toggle('testing:' + eng, true),
      }, testing.length
        ? testing.map((a) => card(a, false))
        : h('div', { className: 'rt-atest-meta', style: { paddingBottom: 4 } }, "No assets are currently \"testing\"")))

      /* 最近动过（默认折叠，可记忆） */
      body.push(h(Section, {
        key: 'recent', tone: 'past', title: "Recently active", count: recent.length + " hosts",
        sub: "Tested assets",
        open: collapse.isOpen('recent:' + eng, false),
        onToggle: collapse.toggle('recent:' + eng, false),
      }, recent.length ? recent.map((a) => card(a, true)) : h('div', { className: 'rt-atest-meta' }, "None")))

      /* 待测队列（默认折叠，可记忆） */
      body.push(h(Section, {
        key: 'queue', tone: 'queue', title: "To-test queue",
        count: (data ? (data.untested || 0) : 0) + " hosts",
        sub: "Rank which hosts to hit first by exploitability and port count",
        open: collapse.isOpen('queue:' + eng, false),
        onToggle: collapse.toggle('queue:' + eng, false),
      }, queue.length
        ? queue.map((a) => card(a, true)).concat([
            h('div', { key: 'queueHint', className: 'rt-atest-meta', style: { paddingTop: 4 } },
              "See the \"Asset mapping\" page for the full list (with filters and sorting)")])
        : h('div', { className: 'rt-atest-meta' }, "No assets to test")))

      return h('div', { className: 'rt-main' },
        conclusion,
        err ? h('div', { className: 'rt-err' }, err) : null,
        data === null && !err ? h('div', { className: 'rt-empty' }, "Loading…") : null,
        h('div', { className: 'rt-body', style: { overflow: 'auto' } },
          h('div', { style: { padding: '6px 12px 14px' } }, body)))
    }

    /* ---------------------------------------------------------- 会话与入口（WebShell / 隧道） */
    /**
     * 打内网最容易出的问题：拿到 WebShell 或隧道之后忘了登记，过一会儿就"忘了还有入口可用"。
     * 这个页签把事实库里的 WebShell 与隧道集中展示，带连通状态，并可一键让 host 侧实测。
     */
    function SessionTab(props) {
      const eng = props.engagement
      const refreshKey = props.refreshKey || 0
      const [data, setData] = React.useState(null)
      const [err, setErr] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [msg, setMsg] = React.useState(null)
      const [copied, setCopied] = React.useState(null)

      const load = () => {
        if (!eng) return
        api({ op: 'sessions', engagement: eng }).then((r) => {
          if (!r || r.ok === false) { setErr((r && r.error) || "Failed to read"); return }
          setErr(null)
          setData(r)
        }, (e) => setErr(String((e && e.message) || e)))
      }
      React.useEffect(load, [eng, refreshKey])

      const probe = () => {
        setBusy(true); setMsg(null)
        api({ op: 'probeSessions', engagement: eng, timeoutMs: 6000 }).then((r) => {
          setBusy(false)
          if (!r || r.ok === false) { setMsg({ err: (r && r.error) || "Check failed" }); load(); return }
          const on = (r.webshells || []).filter((x) => x.status === 'online').length
          const act = (r.tunnels || []).filter((x) => x.status === 'active').length
          setMsg({ ok: "Check complete: WebShell online " + on + '/' + (r.webshells || []).length + ", tunnels available " + act + '/' + (r.tunnels || []).length })
          load()
        }, (e) => { setBusy(false); setMsg({ err: String((e && e.message) || e) }) })
      }

      /* 只有真的写进剪贴板才把按钮点亮成「已复制」；失败时如实报错 */
      const copy = (key, text) => copyWithFeedback(text, text, (okFlag, message) => {
        if (!okFlag) { setMsg({ err: message }); return }
        setCopied(key)
        setTimeout(() => setCopied((c) => (c === key ? null : c)), 1500)
      })

      const markTunnel = (t, status) => {
        setMsg(null)
        api({ op: 'updateTunnel', engagement: eng, id: t.id, patch: { status: status, check_note: "Manually marked in UI" } })
          .then(() => load(), (e) => setMsg({ err: String((e && e.message) || e) }))
      }
      const markShell = (w, status) => {
        setMsg(null)
        api({ op: 'updateWebshell', engagement: eng, id: w.id, patch: { status: status, check_note: "Manually marked in UI" } })
          .then(() => load(), (e) => setMsg({ err: String((e && e.message) || e) }))
      }

      const sessCollapse = useCollapse('sessions:' + eng)
      const totals = (data && data.totals) || {}
      const shells = (data && data.webshells) || []
      const tunnels = (data && data.tunnels) || []
      const statusDot = (s) => h('span', { className: s === 'online' || s === 'active' ? 'rt-dot-on' : (s === 'unknown' || !s ? 'rt-dot-unk' : 'rt-dot-off') })
      /* 卡片里统一用「标签 + 值」两列，长文本自动换行 —— 比一行点分隔好扫读 */
      const fact = (label, value) => h('div', { className: 'rt-sess-fact' }, h('b', null, label), h('span', null, value))
      /* 交付要求：马必须是冰蝎/哥斯拉加密马（用户才连得上），内网必须走 suo5 隧道 */
      const isEncryptedShell = (t) => /behinder|godzilla|冰蝎|哥斯拉/i.test(String(t || ''))
      const isSuo5 = (t) => /suo5/i.test(String(t || ''))
      /* 提示条：只留一句结论 + 可展开的做法（原来是把三段长解释平铺，正文全被淹掉） */
      const hint = (key, title, detail) => h('div', { key, className: 'rt-hint' },
        h('b', null, title),
        h('details', { className: 'rt-sess-fold', style: { marginTop: 3 } },
          h('summary', null, "How to do it (click to expand)"),
          h('div', { style: { marginTop: 4 } }, detail)))
      const hints = []
      const badShells = shells.filter((w) => !isEncryptedShell(w.shell_type))
      const legitTunnels = tunnels.filter((t) => t.legit === true)
      if (badShells.length > 0) {
        hints.push(hint('h1', "Has " + badShells.length + " entries are not Behinder/Godzilla shells (users cannot connect, so they are not deliverable entries)",
          "Use the webshell-toolkit skill to re-upload a Behinder (behinder) or Godzilla (godzilla) shell,"
          + "and write shell_type + pass_key into redteam_webshell_add. Note in the remarks if it's only for temporary relay."))
      }
      if (tunnels.length > 0 && legitTunnels.length === 0) {
        hints.push(hint('h3', "Existing " + tunnels.length + " channels do not count as \"crossing the target boundary\" (not counted as boundary/intranet breach)",
          "socks5, frp, or proxies opened on your own VPS/self-hosted server don't count as tunnels. It must be a channel initiated by the target side:"
          + "Target reverse shell back to us, frp/Stowaway client running on the target, or a suo5/HTTP tunnel built through the target's WebShell; describe it with entry_kind when registering."))
      }
      const activeSuo5 = tunnels.filter((t) => isSuo5(t.kind) && t.status === 'active')
      const activeOthers = tunnels.filter((t) => !isSuo5(t.kind) && t.status === 'active' && t.legit === true)
      if (shells.length > 0 && activeSuo5.length === 0) {
        hints.push(hint('h2',
          activeOthers.length > 0
            ? "No suo5 channel (existing " + activeOthers.length + " other tunnels available, can scan directly)"
            : "No usable intranet tunnel yet (suo5 is the standard channel)",
          "Use the suo5-tunnel skill to set up a socks5 tunnel through the WebShell above, then redteam_tunnel_add"
          + " (kind=suo5, listen=127.0.0.1:1080, entry=WebShell URL, reach=reachable subnet) to register,"
          + "Finally click \"Check connectivity\" to confirm status=active."))
      }

      const shellCards = shells.map((w) => h('div', { key: 'w' + w.id, className: 'rt-sess' },
        h(CardHead, {
          children: [
            statusDot(w.status),
            h('span', { className: 'rt-sess-title', title: w.url }, w.url),
            h('span', { className: 'rt-tag rt-tag-' + (w.status === 'online' ? 'live' : 'passive') }, w.status === 'online' ? "Online" : (w.status || "Unknown")),
            h('span', { className: 'rt-tag rt-tag-active' }, w.shell_type || 'webshell'),
            isEncryptedShell(w.shell_type) ? null : h('span', { className: 'rt-tag rt-tag-warn' }, "User cannot connect"),
          ],
          actions: [
            copied === 'cmd' + w.id
              ? h('span', { className: 'rt-tag', style: { color: '#10b981' } }, "Copied")
              : h('button', {
                  className: 'rt-btn', style: { padding: '0 6px', fontSize: 11 },
                  onClick: () => copy('cmd' + w.id, 'curl -s "' + w.url + '"'),
                }, "Copy URL"),
            h('button', {
              className: 'rt-btn', style: { padding: '0 6px', fontSize: 11 },
              onClick: () => markShell(w, 'offline'),
            }, "Mark inactive"),
          ],
        }),
        h(Meta, { compact: true, className: 'rt-sess-meta', rows: [
          ["Type", isEncryptedShell(w.shell_type) ? "Encrypted shell (Behinder/Godzilla, users can connect directly)" : "Non-encrypted shell — users cannot connect; temporary relay only"],
          ["Privilege", w.privilege || "Not recorded"],
          ["Asset", w.asset_ip || '—'],
          ["Connection password", w.pass_key ? h(SecretText, { value: w.pass_key }) : "Not recorded"],
          ["Credential reference", w.secret_ref ? h('span', { className: 'rt-mono' }, w.secret_ref) : '—'],
          ["Last check", (w.last_check ? fmt(w.last_check) : "Not checked")
            + (w.latency_ms !== null && w.latency_ms !== undefined ? "(" + w.latency_ms + "ms)" : '')],
          ["Discovered", (w.created_at ? fmt(w.created_at) : "Time unknown") + (w.found_by_agent ? ' · ' + w.found_by_agent : '')],
        ] }),
        w.check_note ? h(RawFold, { label: "Check notes (click to expand)", text: w.check_note }) : null,
        w.note ? h(RawFold, { label: "Notes (click to expand)", text: w.note }) : null))

      const tunnelCards = tunnels.map((t) => {
        const proxy = t.listen ? 'socks5://' + t.listen : ''
        const gogoCmd = t.listen ? "./gogo -i <intranet CIDR> -m ss --ping -p top2,win,db --proxy " + proxy : ''
        const fscanCmd = t.listen ? "./fscan -h <intranet CIDR> -np -nobr -nopoc -socks5 " + t.listen + ' -o intranet.txt' : ''
        const legitLabel = t.legit === true
          ? h('span', { className: 'rt-tag rt-tag-live', title: t.entry_kind_label || '' }, "Target-side channel")
          : (t.legit === false
              ? h('span', { className: 'rt-tag rt-tag-warn', title: "A channel opened only on your own VPS/self-hosted server that never touches the target — not a boundary/intranet breach" }, "Not a breach")
              : h('span', { className: 'rt-tag', title: "entry_kind not declared: specify what the target-side end is (target-outbound / target-http / target-agent)" }, "To confirm"))
        return h('div', { key: 't' + t.id, className: 'rt-sess' },
          h(CardHead, {
            children: [
              statusDot(t.status),
              h('span', { className: 'rt-sess-title', title: proxy || t.listen }, proxy || "(no listen address)"),
              h('span', { className: 'rt-tag rt-tag-passive' }, t.kind || 'tunnel'),
              isSuo5(t.kind) ? null : h('span', { className: 'rt-tag rt-tag-warn' }, "Non-suo5 standard channel"),
              legitLabel,
              t.reach ? h('span', { className: 'rt-tag' }, "Reachable " + t.reach) : null,
            ],
            actions: [
              h('button', {
                className: 'rt-btn', style: { padding: '0 6px', fontSize: 11 },
                onClick: () => copy('sock' + t.id, t.listen || ''),
              }, copied === 'sock' + t.id ? "Copied" : "Copy address"),
              t.status === 'active'
                ? h('button', { className: 'rt-btn', style: { padding: '0 6px', fontSize: 11 }, onClick: () => markTunnel(t, 'down') }, "Mark inactive")
                : h('button', { className: 'rt-btn', style: { padding: '0 6px', fontSize: 11 }, onClick: () => markTunnel(t, 'active') }, "Mark available"),
            ],
          }),
          h(Meta, { compact: true, className: 'rt-sess-meta', rows: [
            ["Proxy address", t.listen ? h('span', { className: 'rt-mono' }, proxy) : "Listen address not filled"],
            ["Type", (t.kind || 'tunnel') + (isSuo5(t.kind) ? " (standard channel)" : '')],
            ["Target-side entry", t.entry ? h(ClampText, { text: t.entry, lines: 2, className: 'rt-http-line' }) : "Not registered"],
            ["Cross boundary", legitLabel],
            ["Reachable subnets", t.reach || "Not recorded"],
            ["Asset", t.asset_ip || '—'],
            ["Last check", (t.last_check ? fmt(t.last_check) : "Not checked")
              + (t.latency_ms !== null && t.latency_ms !== undefined ? "(" + t.latency_ms + "ms)" : '')],
            ["Create", (t.created_at ? fmt(t.created_at) : "Time unknown") + (t.found_by_agent ? ' · ' + t.found_by_agent : '')],
          ] }),
          t.check_note ? h(RawFold, { label: "Check notes (click to expand)", text: t.check_note }) : null,
          t.note ? h(RawFold, { label: "Notes (click to expand)", text: t.note }) : null,
          /* 命令默认折叠：卡片首要信息是"这条通道能不能用、通向哪"，命令按需展开 */
          t.command ? h('details', { className: 'rt-sess-fold' },
            h('summary', null, "Setup command (click to expand / copy)"),
            h('div', Object.assign({ className: 'rt-code', title: "Click to copy" }, clickable(() => copy('c' + t.id, t.command), { label: "Copy command" })),
              copied === 'c' + t.id ? "Copied" : t.command)) : null,
          t.status === 'active' && t.listen
            ? h('details', { className: 'rt-sess-fold' },
                h('summary', null, "Scan through this tunnel (gogo / fscan commands)"),
                h('div', { className: 'rt-sess-cmd' },
                  h('div', Object.assign({ className: 'rt-code', title: "Click to copy" }, clickable(() => copy('g' + t.id, gogoCmd), { label: "Copy gogo command" })),
                    copied === 'g' + t.id ? "Copied" : gogoCmd),
                  h('div', Object.assign({ className: 'rt-code', style: { display: 'block', marginTop: 3 }, title: "Click to copy" }, clickable(() => copy('f' + t.id, fscanCmd), { label: "Copy fscan command" })),
                    copied === 'f' + t.id ? "Copied" : fscanCmd)))
            : null)
      })

      return h('div', { className: 'rt-main' },
        h('div', { className: 'rt-toolbar' },
          h('span', { style: { fontWeight: 600 } }, "Sessions & entries"),
          h('span', { className: 'rt-tag' }, 'WebShell ' + (totals.webshellsOnline || 0) + '/' + (totals.webshells || 0) + " online"),
          h('span', { className: 'rt-tag' }, "Tunnel " + (totals.tunnelsActive || 0) + '/' + (totals.tunnels || 0) + " available"),
          h('span', { className: 'rt-tag' }, "Credentials " + (totals.credentials || 0)),
          h('span', { className: 'rt-tag' }, "Access sessions " + (totals.access || 0)),
          h('div', { className: 'rt-spacer' }),
          h('button', { className: 'rt-btn rt-btn-primary', disabled: busy, onClick: probe }, busy ? "Checking…" : "Check connectivity"),
          h('button', { className: 'rt-btn', onClick: load }, "Refresh")),
        msg ? h('div', { className: msg.err ? 'rt-err' : 'rt-foot' }, msg.err || msg.ok) : null,
        err ? h('div', { className: 'rt-err' }, err) : null,
        h('div', { className: 'rt-body', style: { overflow: 'auto' } },
          !shells.length && !tunnels.length
            ? h('div', { className: 'rt-empty' },
                h('div', null, "No WebShells or tunnels registered yet."),
                h('div', { style: { marginTop: 6, fontSize: 12 } },
                  "After getting a WebShell use redteam_webshell_add; after setting up a tunnel use redteam_tunnel_add (suo5 / socks5 / ssh -R); agents can then see them via redteam_sessions."))
            : null,
          hints.length ? h('div', { style: { padding: '8px 10px 0' } }, hints) : null,
          h(Section, {
            key: 'webshells', tone: 'queue', title: 'WebShell',
            count: (totals.webshellsOnline || 0) + '/' + (totals.webshells || 0) + " online",
            sub: "Live controllable entries",
            open: sessCollapse.isOpen('shells', true), onToggle: sessCollapse.toggle('shells', true),
          }, shells.length
            ? h('div', { className: 'rt-sess-grid', style: { padding: 0 } }, shellCards)
            : h('div', { className: 'rt-atest-meta' }, "None (register with redteam_webshell_add after getting a WebShell)")),
          h(Section, {
            key: 'tunnels', tone: 'test', title: "Intranet tunnels",
            count: (totals.tunnelsActive || 0) + '/' + (totals.tunnels || 0) + " available",
            sub: "Can be used directly as a scanner proxy",
            open: sessCollapse.isOpen('tunnels', true), onToggle: sessCollapse.toggle('tunnels', true),
          }, tunnels.length
            ? h('div', { className: 'rt-sess-grid', style: { padding: 0 } }, tunnelCards)
            : h('div', { className: 'rt-atest-meta' }, "None (register with redteam_tunnel_add after setting up a tunnel)"))))

    }

    /* ---------------------------------------------------------- 错误边界 */
    /**
     * 单个页签渲染出错时只降级该页签，不拖垮整个面板：面板与侧栏按钮保持可用，
     * 用户可一键回到资产测绘。（此前面板整块消失、按钮点不开就是缺了这层保护。）
     */
    class RtBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }
      static getDerivedStateFromError(error) {
        return { error: error }
      }
      componentDidCatch(error) {
        try { console.error("[redteam-ui] page render error:", error) } catch (e) { /* ignore */ }
      }
      render() {
        if (this.state.error) {
          const msg = this.state.error && this.state.error.message ? this.state.error.message : String(this.state.error)
          return h('div', { className: 'rt-pane' },
            h('div', { className: 'rt-err' }, "This page failed to render:" + msg),
            h('button', {
              className: 'rt-btn',
              onClick: () => { this.setState({ error: null }); setUI({ tab: 'assets' }) },
            }, "Back to asset mapping"))
        }
        return this.props.children
      }
    }

    /**
     * 智能体页签：并发名额（默认 3，可配置）+ 六个角色与它们的提示词。
     * 主会话派活前先看这里的名额，用户也能一眼看到"现在还能拉起几个智能体"。
     */
    function AgentsTab(props) {
      const eng = props.engagement
      const refreshKey = props.refreshKey || 0
      const [roles, setRoles] = React.useState(null)
      const [err, setErr] = React.useState(null)
      const [openRole, setOpenRole] = React.useState('plan')
      const [concurrency, setConcurrency] = React.useState(null)
      const [busy, setBusy] = React.useState(false)

      const load = () => {
        setBusy(true)
        api({ op: eng ? 'prompts' : 'bootstrap', engagement: eng || undefined }).then((r) => {
          setBusy(false)
          if (!r || r.ok === false) { setErr((r && r.error) || "Failed to read"); return }
          setErr(null)
          if (r.roles) setRoles(r.roles)
        }, (e) => { setBusy(false); setErr(String((e && e.message) || e)) })
        /* 并发名额按"当前跑着的子智能体"算；host 侧读 subagents 注册表 */
        api({ op: 'agentsStatus' }).then((r) => {
          if (r && r.ok !== false) setConcurrency(r)
        }, () => {})
      }
      React.useEffect(load, [eng, refreshKey])

      const list = roles || []
      const current = list.find((x) => x.role === openRole) || list[0]
      const used = concurrency ? concurrency.used : null
      const max = concurrency ? concurrency.max : 3
      return h('div', { className: 'rt-main' },
        h('div', { className: 'rt-toolbar' },
          h('span', { style: { fontWeight: 600 } }, "Combat agents"),
          h('span', { className: 'rt-tag rt-tag-passive' }, "Concurrency limit " + max),
          used === null
            ? h('span', { className: 'rt-tag' }, "Usage unknown")
            : h('span', { className: 'rt-tag' + (used >= max ? ' rt-tag-warn' : ' rt-tag-live') }, "Running " + used + " / remaining " + Math.max(max - used, 0)),
          h('div', { className: 'rt-spacer' }),
          h('button', { className: 'rt-btn', disabled: busy, onClick: load }, busy ? "Reading…" : "Refresh")),
        h('div', { className: 'rt-pane' },
          err ? h('div', { className: 'rt-err' }, err) : null,
          (() => {
            const running = (concurrency && concurrency.running) || []
            return h('div', { className: 'rt-card' },
              h('h4', null, "Roster status"),
              running.length
                ? h('div', { style: { fontSize: 12, lineHeight: 1.8 } }, running.map((x, i) => h('div', { key: 'run' + i },
                    h('span', { className: 'rt-tag rt-tag-live' }, x.activity || 'running'), ' ',
                    h('b', null, x.label || x.parent || "Subagents"), x.mode ? ' · ' + x.mode : '')))
                : h('div', { className: 'rt-foot' }, "No execution agents running; roles and activity will appear here after dispatching."))
          })(),
          h('div', { className: 'rt-card' },
            h('h4', null, "Concurrency rules (hard constraints)"),
            h('div', { style: { fontSize: 12, lineHeight: 1.7 } },
              "· Per target, **at most " + max + " execution agents**; the main session claims a slot with `redteam_agent_slot` before dispatching, and is refused when full.",
              h('br'),
              "· **By default dispatch one at a time, in order**; parallelize only truly independent work.",
              h('br'),
              "· Each session has **its own target binding**: parallel sessions won't mix up reports (subagents inherit the parent session's target).")),
          h('div', { className: 'rt-card' },
            h('h4', null, "Six roles"),
            h('div', { style: { fontSize: 12, lineHeight: 1.8 } },
              "① Recon `recon` — only collect assets; collect the unit's assets completely (including edge and unregistered assets)", h('br'),
              "② Asset assessment `assess` — go through one by one, rate exploitability, and store all in the DB", h('br'),
              "③ Vulnerability discovery `vuln-scan` — dedupe from the DB first → Nday/1day first → unauthorized API probing", h('br'),
              "④ Exploitation `exploit` — first gain server access (Behinder/Godzilla shell) + set up a suo5 tunnel, then pursue other scoring items", h('br'),
              "⑤ Intranet penetration `internal` — go through the tunnel and run the four sub-phases ①②③④ for the intranet yourself (leaf node; does not dispatch work)", h('br'),
              "⑥ Main session `plan` — only plans, dispatches, aggregates, and reports; does not act directly")),
          h(ConcurrencyCard, { concurrency, onSaved: load }),
          h('details', { className: 'rt-card' },
            h('summary', { style: { cursor: 'pointer', fontWeight: 600 } },
              "Role prompts (stored per target; click to edit)"),
            h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary)', margin: '4px 0 6px' } },
              "The full editor is collapsed by default: editing prompts mid-exercise is rare, so check the roster first; save only affects the current target."),
            h(PromptsTab, { engagement: eng, refreshKey: refreshKey }))))
    }

    /**
     * 并发数量配置（同一靶标同时最多几个执行智能体）。
     *
     * 为什么放这儿：这是使用中最常调的一项 —— 派活密了想调大、模型侧开始限速了想调小。
     * 之前只能启动前设 `REDTEAM_MAX_AGENTS` 环境变量，改一次要重启 dsh web。
     * 现在写进 `$DSH_HOME/redteam/settings.json`，工具侧闸门每次现读，**改完立即生效**。
     */
    function ConcurrencyCard(props) {
      const info = props.concurrency || {}
      const [draft, setDraft] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [msg, setMsg] = React.useState(null)
      React.useEffect(() => { if (info.max) setDraft(String(info.max)) }, [info.max])

      const limit = info.limit || 10
      const used = typeof info.used === 'number' ? info.used : null
      const source = info.source === 'settings' ? "Set in panel"
        : info.source === 'env' ? "Env var REDTEAM_MAX_AGENTS" : "Default"
      const n = Number(draft)
      const invalid = !Number.isFinite(n) || Math.floor(n) !== n || n < 1 || n > limit
      const save = () => {
        if (invalid) return
        setBusy(true); setMsg(null)
        api({ op: 'setAgentsMax', max: n }).then((r) => {
          setBusy(false)
          if (!r || r.ok === false) { setMsg({ err: (r && r.error) || "Save failed" }); return }
          setMsg({ ok: "Saved: concurrency limit " + r.max + " (takes effect immediately; no restart)" })
          if (props.onSaved) props.onSaved()
        }, (e) => { setBusy(false); setMsg({ err: String((e && e.message) || e) }) })
      }
      return h('div', { className: 'rt-card' },
        h('h4', null, "Concurrency"),
        h('div', { style: { fontSize: 12, lineHeight: 1.8, marginBottom: 8 } },
          "**Max execution agents per target at once**. Currently in effect: **" + (info.max || '?') + '**'
          + (used === null ? '' : " (running " + used + ", remaining " + Math.max((info.max || 0) - used, 0) + ")")
          + ", source:" + source + ". Changes take effect **immediately**; no restart needed."),
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
          h('input', {
            className: 'rt-input', style: { width: 90 }, type: 'number', min: 1, max: limit,
            value: draft, onChange: (e) => setDraft(e.target.value),
          }),
          h('span', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary)' } }, "Range 1 – " + limit),
          h('button', { className: 'rt-btn rt-btn-primary', disabled: busy || invalid, onClick: save },
            busy ? "Saving…" : "Save"),
          msg && msg.err ? h('span', { style: { fontSize: 12, color: 'var(--rt-danger, #d33)' } }, msg.err) : null,
          msg && msg.ok ? h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } }, msg.ok) : null),
        h('div', { className: 'rt-note', style: { marginTop: 8 } },
          "⚠️ Raising it doesn't mean faster: **concurrency/rate limits are shared per model API key**, so dispatching too many at once makes them compete,"
          + "It shows up as queueing, timeouts, truncated responses, or even rate-limit errors — making test results less stable (missed tests, work abandoned halfway)."
          + "Start with 2–3; raise it only when the key's quota is sufficient and tasks are truly independent."))
    }

    /**
     * 版本显示 + 自动更新按钮。
     *
     * 行为：挂载时静默查一次最新版本（GitHub Release），有新版本就把按钮点亮成
     * 「有新版本 vX」；点击弹出确认框（当前版本 / 最新版本 / 安装位置 / 阻塞项），
     * 确认后由 host 侧执行 安装 → 重启 dsh web（页面会断开，重启后刷新即可）。
     */
    function VersionBar(props) {
      const [info, setInfo] = React.useState(null)
      const [err, setErr] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [open, setOpen] = React.useState(false)
      const [msg, setMsg] = React.useState(null)
      const [countdown, setCountdown] = React.useState(0)

      const check = (silent) => {
        if (!silent) setBusy(true)
        api({ op: 'updateCheck' }).then((r) => {
          setBusy(false)
          if (!r || r.ok === false) {
            /* 开发态或查不到 GitHub Release：只显示当前版本，不报错打扰用户 */
            if (!silent) setErr((r && r.error) || "Failed to check for updates")
            api({ op: 'version' }).then((v) => { if (v && v.ok !== false) setInfo(v) }, () => {})
            return
          }
          setErr(null)
          setInfo(r)
        }, (e) => {
          setBusy(false)
          if (!silent) setErr(String((e && e.message) || e))
          api({ op: 'version' }).then((v) => { if (v && v.ok !== false) setInfo(v) }, () => {})
        })
      }
      React.useEffect(() => { check(true) }, [])

      const apply = () => {
        setBusy(true)
        setMsg(null)
        api({ op: 'updateApply', target: (info && info.latest) || undefined }).then((r) => {
          setBusy(false)
          if (!r || r.ok === false) { setMsg({ err: (r && r.error) || "Update failed" }); return }
          setMsg({ ok: "Installed " + (r.installed || '') + ", restarting dsh web…" })
          /* 重启会断开这个页面：倒计时提示用户稍后刷新 */
          setCountdown(6)
          const t = setInterval(() => {
            setCountdown((n) => {
              if (n <= 1) { clearInterval(t); window.location.reload(); return 0 }
              return n - 1
            })
          }, 1000)
        }, (e) => { setBusy(false); setMsg({ err: String((e && e.message) || e) }) })
      }

      const current = info && info.current ? info.current : (info && info.plugin ? info.plugin.version : null)
      const latest = info && info.latest ? info.latest : null
      const hasNew = !!(info && info.updateAvailable)
      const blockers = (info && info.blockers) || []
      const notes = (info && info.notes) || []
      const mode = info && info.install ? info.install.mode : null

      return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
        h('span', {
          className: 'rt-tag' + (hasNew ? ' rt-tag-warn' : ''),
          title: ("Current version " + (current || "Unknown") + (latest ? "\nLatest version " + latest : '')
            + ((mode === 'dev' || mode === 'source') ? "\nInstall method: local source (not via package manager)" : mode === 'package' ? "\nInstall method: package" : '')
            + (info && info.check_error ? "\nCheck failed:" + info.check_error : '')),
        }, 'v' + (current || '?')),
        hasNew
          ? h('button', {
              className: 'rt-btn rt-btn-primary', disabled: busy,
              onClick: () => { setOpen(true); setMsg(null) },
              title: "New version found " + latest + ": click to view and update in one click (restarts dsh web)",
            }, busy ? "Checking…" : "New version v" + latest)
          : h('button', {
              className: 'rt-btn', disabled: busy, onClick: () => check(false),
              title: "Recheck the latest version on npm",
            }, busy ? "Checking…" : "Check for updates"),
        open
          ? h('div', { className: 'rt-modal', 'aria-hidden': 'true', onClick: () => setOpen(false) },
              h('div', { className: 'rt-modal-box', onClick: (e) => e.stopPropagation() },
                h('h4', { style: { marginTop: 0 } }, "Update RedTeam Mode"),
                h('div', { className: 'rt-kv' }, h('b', null, "Current version"), h('span', null, current || "Unknown")),
                h('div', { className: 'rt-kv' }, h('b', null, "Latest version"), h('span', null, latest || "Unknown")),
                h('div', { className: 'rt-kv' }, h('b', null, "Install method"),
                  h('span', null, (mode === 'dev' || mode === 'source') ? "Local source" : mode === 'package' ? "Package install (" + ((info.install && info.install.packageManager) || 'npm') + ")" : "Unknown")),
                info && info.install && info.install.dir
                  ? h('div', { className: 'rt-kv' }, h('b', null, "Install location"), h('span', { className: 'rt-mono' }, info.install.dir))
                  : null,
                blockers.length
                  ? h('div', { className: 'rt-hint' },
                      h('div', { style: { fontWeight: 600, marginBottom: 4 } }, "Cannot update right now:"),
                      blockers.map((b, i) => h('div', { key: 'b' + i }, '· ' + b)))
                  : null,
                notes.length
                  ? h('div', { className: 'rt-foot', style: { padding: '4px 0' } }, notes.map((n, i) => h('div', { key: 'n' + i }, n)))
                  : null,
                h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', margin: '8px 0' } },
                  "Update process: install the new version → auto-restart dsh web (the current page disconnects and auto-refreshes in about 5–10 seconds)."
                  + "Before restarting it checks whether any agent is running and blocks if so."),
                msg ? h('div', { className: msg.err ? 'rt-err' : 'rt-foot' }, msg.err || msg.ok) : null,
                countdown > 0
                  ? h('div', { className: 'rt-foot' }, "dsh web is restarting," + countdown + " seconds before the page auto-refreshes…")
                  : null,
                h('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 10 } },
                  h('button', { className: 'rt-btn', onClick: () => setOpen(false) }, "Close"),
                  h('button', {
                    className: 'rt-btn rt-btn-primary',
                    disabled: busy || blockers.length > 0,
                    title: (mode === 'dev' || mode === 'source') ? "Install the npm release into the profile (local source changes no longer take effect)" : blockers.length ? "Resolve the blocking items above first" : "Install and restart",
                    onClick: apply,
                  }, busy ? "Updating…" : "Update and restart in one click"))))
          : null)
    }

    /* ---------------------------------------------------------- 常驻面板主体 */
    /**
     * 「未读」状态：按靶标记在 localStorage 里，每 25 秒问一次 host 的 consoleDigest
     * （每个页签的条数 + 最近更新时间）。比本地记住的快照新 → 该页签点红点；
     * 用户点开那个页签就把当前值记成已读，红点消失。
     */
    const UNREAD_KEY = 'rt-unread:'
    const loadUnread = (eng) => {
      try {
        const raw = window.localStorage.getItem(UNREAD_KEY + eng)
        const parsed = raw ? JSON.parse(raw) : null
        return parsed && typeof parsed === 'object' ? parsed : null
      } catch (e) { return null }
    }
    const saveUnread = (eng, value) => {
      try { window.localStorage.setItem(UNREAD_KEY + eng, JSON.stringify(value)) } catch (e) { /* 隐私模式等：不持久化也能用 */ }
    }
    /** 这个页签相对上次查看有没有新内容（条数变多，或最新一条比上次查看还新）。 */
    const digestHasNew = (prev, cur) => {
      if (!cur) return false
      if (!prev) return true
      const pc = Number(prev.count || 0)
      const cc = Number(cur.count || 0)
      if (cc > pc) return true
      const pa = prev.at || ''
      const ca = cur.at || ''
      return ca !== '' && ca !== pa && ca > pa
    }

    function Panel() {
      const st = useUI()
      const session = useSession()
      const sid = session.id
      const sesTitle = session.title
      const [engagements, setEngagements] = React.useState([])
      const [eng, setEng] = React.useState(null)
      const [boundEng, setBoundEng] = React.useState(null)
      /* 面板现在是不是真在跟当前会话走。
         不能只看 boundEng === eng：用户手选到"恰好就是本会话靶标"时那两个值本来就相等，
         但语义是手选、不是跟随 —— 状态提示得说实话，否则"我明明手选了它还说我跟着会话"。 */
      const [following, setFollowing] = React.useState(false)
      /* 当前显示的靶标是怎么来的：落盘绑定 / 会话标题 / 上次选择 / 默认单位 ——
         排查"为什么不跟随"时，第一眼看的就是它（面板底部会显示）。 */
      const [followSource, setFollowSource] = React.useState(null)
      const [snapshot, setSnapshot] = React.useState(null)
      const [err, setErr] = React.useState(null)
      const [newName, setNewName] = React.useState('')
      /* manualPickRef：用户手选过的**会话 id**（null = 当前这个会话没被手选过）。
         手选之后，本会话内不再自动跟随（子智能体状态刷新很频繁，不能把选中项抢回去）；
         但**切到别的会话就该重新跟随** —— 以前的布尔开关是全局的，一次手选会永久
         压住后续所有会话的自动跟随（实测缺陷：切到别的会话面板不跟着换）。 */
      const manualPickRef = React.useRef(null)
      const manualHere = () => manualPickRef.current !== null && manualPickRef.current === sessionId
      /* 面板宽度按靶标之外**全局**记住：拖一次就够，不该每次刷新都回到 620px。
         夹在 [380,900] 之间并做兜底，避免 localStorage 里的脏值把面板挤没。 */
      const [width, setWidth] = React.useState(() => {
        try {
          const saved = Number(window.localStorage.getItem('rt-dock-width'))
          if (Number.isFinite(saved) && saved >= 380 && saved <= 900) return saved
        } catch (e) { /* 隐私模式：用默认值 */ }
        return 620
      })
      const [creating, setCreating] = React.useState(false)
      const [refreshKey, setRefreshKey] = React.useState(0)
      const [digest, setDigest] = React.useState(null)
      const [seen, setSeen] = React.useState(null)
      const [full, setFull] = React.useState(() => isFullWindow())

      /* 桌面端 / 弹窗被拦：由侧栏的「全面浏览」广播，在当前窗口进入同一套 full overlay。 */
      React.useEffect(() => {
        const onOpen = () => {
          setFull(true)
          try { window.history.replaceState(null, '', window.location.pathname + window.location.search + '#redteam-full') } catch { /* ignore */ }
        }
        window.addEventListener(FULL_REQUEST_EVENT, onOpen)
        return () => window.removeEventListener(FULL_REQUEST_EVENT, onOpen)
      }, [])

      /* 面板宽度 → :root 自定义属性（frame 的 padding-right 依赖它） */
      React.useEffect(() => {
        setDockWidth(width)
        try { window.localStorage.setItem('rt-dock-width', String(width)) } catch (e) { /* 隐私模式 */ }
      }, [width])

      const loadSnapshot = (id) => {
        if (!id) { setSnapshot(null); return }
        api({ op: 'snapshot', engagement: id }).then((r) => {
          if (!r || r.ok === false) { setErr((r && r.error) || "Load failed"); return }
          setErr(null)
          setSnapshot(r)
        }, (e) => setErr(String((e && e.message) || e)))
      }

      const refreshList = (selectId) => {
        api({ op: 'bootstrap' }).then((b) => {
          setEngagements((b && b.engagements) || [])
          if (selectId) { setEng(selectId); loadSnapshot(selectId) }
        }, () => {})
      }

      /* 自动选中某个靶标 = 跟随会话（不是用户手点）：同时清掉本会话的手选标记 */
      const followTo = (id, list, source) => {
          const known = (list || engagements).some((x) => x.id === id)
        if (!known) return false
        manualPickRef.current = null
        setFollowing(true)
        setFollowSource(source || 'bound')
        setEng(id)
        rememberEngagement(id)
        loadSnapshot(id)
        return true
      }

      /**
       * 会话切换 → 面板跟着换靶标。
       *
       * 命中顺序：① 这个会话绑定的靶标（host 侧 sessions.json，智能体开靶标时写入）
       * → ② 本设备上次用过的靶标（老会话没有绑定条目时的兜底）
       * → ③ 什么都不动（还没靶标时，面板保持"还没有靶标"的引导态）。
       *
       * 只在**当前靶标是自动选中的**时候才改写：用户刚在下拉里手选了别的靶标，
       * 不能被一次会话重渲染（子智能体状态刷新很频繁）抢回去。
       */
      const bindSeq = React.useRef(0)
      const applySessionBinding = (id, list, title) => {
        const known = list || engagements
        if (!known.length) return
        const seq = (bindSeq.current += 1)
        /* 本次请求属于哪个会话：响应回来时用**闭包里的**这个值比对当前会话。
           不能读模块级的 sessionId —— 在本机这种"响应几乎立刻回来"的时序里，
           它可能已经被本轮渲染改掉，迟到的响应就能混过检查（界面会闪上一个会话的靶标）。 */
        const forSession = id
        /* 先问「这个会话绑的是哪个靶标」：答不出来（老会话 / 从没绑过）再谈兜底。
           老 host 没有这个 op → 走 catch，等于"没绑定"，行为与升级前完全一致。 */
        api({ op: 'sessionBinding', session: id }).then((r) => {
          if (seq !== bindSeq.current) return         /* 期间又切了会话：这一轮作废 */
          if (sessionId !== forSession) return        /* 迟到的响应：当前会话已经不是它了 */
          const bound = r && r.ok !== false && typeof r.bound === 'string' && r.bound ? r.bound : null
          setBoundEng(bound)
          /* 本会话没绑靶标：不算"跟随"，状态提示要说实话 */
          if (bound === null) setFollowing(false)
          if (manualHere() && eng !== null) return   /* 本会话被手选过：这次不抢 */
          if (bound !== null && followTo(bound, known, 'bound')) return
          /* 落盘表里没有这个会话（升级前建的会话就是这种）→ 用会话标题（= 工作目录名
             = 靶标单位名）反查。这条兜底不依赖任何记账，命中率最高。 */
          const byTitle = engagementByTitle(title, known)
          if (byTitle !== null && followTo(byTitle, known, 'title')) return
          const last = lastEngagement()
          if (last !== null && followTo(last, known, 'last')) return
        }, () => { if (seq === bindSeq.current) setBoundEng(null) })
      }

      React.useEffect(() => {
        api({ op: 'bootstrap' }).then((r) => {
          if (!r || r.ok === false) { setErr((r && r.error) || "Cannot connect to asset DB"); return }
          const list = r.engagements || []
          setEngagements(list)
          const fallback = r.current || (list[0] && list[0].id) || null
          if (fallback) {
            manualPickRef.current = null
            setFollowing(false)
            setFollowSource('default')
            setEng(fallback)
            loadSnapshot(fallback)
          }
          /* 会话 id 比 bootstrap 先到：立刻按会话绑定纠偏；还没到就等下面那个 effect
             （HeaderButton 把 id 写进来时它自然会跑）。 */
          if (sessionId !== null) applySessionBinding(sessionId, list, sessionTitle)
        }, (e) => setErr(String((e && e.message) || e)))
      }, [])

      /* 当前会话变化（切会话 / 子智能体状态刷新）→ 把面板对齐到该会话绑定的靶标 */
      React.useEffect(() => {
        if (sid === null || !engagements.length) return
        applySessionBinding(sid, engagements, sesTitle)
      }, [sid, sesTitle, engagements.length])

      const openEngagement = (nameArg) => {
        const name = String(nameArg || newName).trim()
        if (!name) return
        setCreating(true)
        api({ op: 'openEngagement', name: name }).then((r) => {
          setCreating(false)
          if (!r || r.ok === false) { setErr((r && r.error) || "Create failed"); return }
          setNewName('')
          refreshList(r.engagement && r.engagement.id)
        }, (e) => { setCreating(false); setErr(String((e && e.message) || e)) })
      }

      /** 刷新：重新拉取名册/快照，并让当前页签重新取数。 */
      const refreshAll = () => {
        setRefreshKey((k) => k + 1)
        api({ op: 'bootstrap' }).then((b) => {
          setEngagements((b && b.engagements) || [])
          if (eng) loadSnapshot(eng)
        }, () => { if (eng) loadSnapshot(eng) })
      }

      const startResize = (e) => {
        e.preventDefault()
        const startX = e.clientX
        const startW = width
        const move = (ev) => setWidth(Math.max(380, Math.min(900, startW + (startX - ev.clientX))))
        const up = () => {
          window.removeEventListener('mousemove', move)
          window.removeEventListener('mouseup', up)
        }
        window.addEventListener('mousemove', move)
        window.addEventListener('mouseup', up)
      }

      /* 切靶标：重新读该靶标的未读快照，并立刻取一次摘要 */
      React.useEffect(() => {
        if (!eng) { setDigest(null); setSeen(null); return undefined }
        setSeen(loadUnread(eng))
        let alive = true
        let digestInflight = false
        const tick = () => {
          if (digestInflight) return        /* 上一轮还没回来，跳过这一轮，别把请求堆起来 */
          digestInflight = true
          api({ op: 'consoleDigest', engagement: eng }).then((r) => {
            if (alive && r && r.ok !== false && r.sections) setDigest(r.sections)
          }, () => { /* 网络异常：不打断，等下一轮 */ })
            .finally(() => { digestInflight = false })
        }
        tick()
        const timer = window.setInterval(tick, 25000)
        return () => { alive = false; window.clearInterval(timer) }
      }, [eng, refreshKey])

      /**
       * 打开某个页签 = 看过这个页签的内容：把当前摘要记成已读。
       * 没读过（第一次打开面板）不算新内容 —— 否则一进来满屏红点，反而看不出"哪里有新东西"。
       */
      const markTabSeen = React.useCallback((tab) => {
        if (!eng) return
        setSeen((prev) => {
          const base = prev || (() => {
            const fresh = {}
            for (const [k, v] of Object.entries((digest || {}))) fresh[k] = { count: Number(v.count || 0), at: v.at || null }
            return fresh
          })()
          const next = Object.assign({}, base)
          const cur = digest && digest[tab]
          if (cur) next[tab] = { count: Number(cur.count || 0), at: cur.at || null }
          saveUnread(eng, next)
          return next
        })
      }, [eng, digest])

      const unreadOf = (tab) => {
        if (!eng || !digest) return false
        if (!seen) return false
        return digestHasNew(seen[tab], digest[tab])
      }

      const stats = (snapshot && snapshot.stats) || {}
      const tabs = [
        ['assets', "Asset mapping"], ['agents', "Agent"], ['sessions', "Session tunnels"],
        ['artifacts', "Credentials & files"],
        ['findings', "Vulnerability results"],
        ['scores', "Scoring target"], ['report', "Report"],
        ['knowledge', "Knowledge base"],
        /* 「智能体提示词」已并入「智能体」页：并发数量配置与角色提示词编辑在同一处 */
        ['skills', "Skills"],
      ]
      /* 5 个一级分区；二级仍是原来的 9 个页签。一级只负责分组，不重复渲染业务页。 */
      const TAB_GROUPS = [
        { key: 'overview', label: "Situation", tabs: ['overview'] },
        { key: 'assets', label: "Assets", tabs: ['assets'] },
        { key: 'results', label: "Achievements", tabs: ['findings', 'scores'] },
        { key: 'report', label: "Report", tabs: ['report'] },
        { key: 'resources', label: "Resources", tabs: ['sessions', 'artifacts', 'knowledge', 'skills', 'agents'] },
      ]
      const groupOf = (tab) => TAB_GROUPS.find((g) => g.tabs.indexOf(tab) !== -1) || TAB_GROUPS[1]
      const activeGroup = groupOf(st.tab)
      const goTab = (tab) => { markTabSeen(tab); setUI({ tab: tab }) }
      const openFull = () => { openFullView() }
      const exitFull = () => {
        setFull(false)
        /* 用 window.open 打开的独立窗口能关就关；同窗全屏只清 hash，不刷新。 */
        try {
          if (window.opener && !window.opener.closed) { window.close(); return }
        } catch (e) { /* 非脚本打开的窗口无法关闭 */ }
        try { window.history.replaceState(null, '', window.location.pathname + window.location.search) } catch (e) { /* ignore */ }
      }
      React.useEffect(() => {
        if (!full) return undefined
        const onKey = (e) => { if (e.key === 'Escape') exitFull() }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [full])
      let body
      if (err) body = h('div', { className: 'rt-err' }, err)
      /* 知识库是全局的（跨靶标共享），但**默认跟着会话的靶标筛**：
         打 B 单位时打开知识库，第一眼就该是 B 单位攒下的武器，而不是 200 条混在一起。
         筛掉了也能一键切回「全部来源靶标」，共享属性没变。
         传的是**会话绑定的靶标**（boundEng）而不是面板当前显示的那个：用户手选
         去看别的单位时，知识库仍应对齐"本会话在打的单位"这份语境。 */
      else if (st.tab === 'overview') body = h(OverviewTab, {
        engagement: eng, snapshot: snapshot, refreshKey: refreshKey,
        onGo: (tab) => goTab(tab),
      })
      else if (st.tab === 'artifacts') body = h(ArtifactsTab, { engagement: eng, refreshKey: refreshKey })
      else if (st.tab === 'knowledge') body = h(KnowledgeTab, { refreshKey: refreshKey, engagement: boundEng || eng || '' })
      else if (!eng) {
        body = h('div', { className: 'rt-pane' },
          h('div', { className: 'rt-card' },
            h('h4', null, "No targets yet"),
            h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', marginBottom: 8 } },
              "Enter the exercise target unit name to create the exercise and start asset mapping."),
            h('div', { style: { display: 'flex', gap: 8 } },
              h('input', {
                className: 'rt-input', style: { flex: 1 }, placeholder: "e.g. Example Technology Co., Ltd.",
                value: newName, onChange: (e) => setNewName(e.target.value),
                onKeyDown: (e) => { if (e.key === 'Enter') openEngagement() },
              }),
              h('button', { className: 'rt-btn rt-btn-primary', disabled: creating, onClick: () => openEngagement() },
                creating ? "Creating…" : "Create target"))))
      } else if (st.tab === 'assets') body = h(AssetsTab, { engagement: eng, snapshot: snapshot, refreshKey: refreshKey, onRefresh: refreshAll, onData: () => loadSnapshot(eng) })
      /* 「当前测试」已并入资产测绘页（左侧 C 段分组同级入口），旧的 #testing 链接落到资产页 */
      else if (st.tab === 'testing') body = h(AssetsTab, { engagement: eng, snapshot: snapshot, refreshKey: refreshKey, onRefresh: refreshAll, onData: () => loadSnapshot(eng) })
      else if (st.tab === 'agents') body = h(AgentsTab, { engagement: eng, refreshKey: refreshKey })
      else if (st.tab === 'sessions') body = h(SessionTab, { engagement: eng, refreshKey: refreshKey })
      else if (st.tab === 'findings') body = h(FindingsTab, { engagement: eng, refreshKey: refreshKey })
      else if (st.tab === 'report') body = h(ReportTab, { engagement: eng, refreshKey: refreshKey })
      /* 「攻击文件」已并入漏洞战果页（子页签 + 每条漏洞详情里的关联文件），旧链接落到漏洞战果 */
      else if (st.tab === 'attackfiles') body = h(FindingsTab, { engagement: eng, refreshKey: refreshKey })
      else if (st.tab === 'scores') body = h(ScoreTab, { engagement: eng, refreshKey: refreshKey })
      else if (st.tab === 'prompts') body = h(AgentsTab, { engagement: eng, refreshKey: refreshKey })
      else body = h(SkillsTab, { engagement: eng, refreshKey: refreshKey })

      const shellProps = full
        ? { className: 'rt-full', style: { display: 'flex' } }
        : { className: 'rt-dock', 'data-open': st.open ? '1' : '0', style: { width: width + 'px', display: st.open ? 'flex' : 'none' } }

      return h('div', shellProps,
        full ? null : h('div', { className: 'rt-grip', onMouseDown: startResize }),
        h('div', { className: 'rt-head' },
          h('div', { className: 'rt-title' }, h('span', { className: 'rt-dot' }),
            full ? "RedTeam Full View" : "RedTeam Console",
            full ? h('span', { className: 'rt-tag', style: { marginLeft: 6 } }, "Separate window") : null),
          /* 「跟随会话」状态：一眼看清面板显示的是不是当前会话的靶标。
             判定顺序 = 手选优先 → 落盘绑定 → 标题反查 → 未绑靶标：
             · 手选过（黄，可点回本会话靶标）：本会话内不再自动跟随，如实说"未跟随"；
             · 绑定命中（绿）：面板显示的正是本会话绑定的靶标；
             · 标题反查（绿）：本会话没有绑定记录，靠会话标题（工作目录名）认出来的；
             · 其余（灰）：既不跟随也没记录 —— 不假装已绑定。 */
          sid === null
            ? null
            : (manualHere()
                ? h('span', {
                    className: 'rt-tag ' + (boundEng !== null ? 'rt-tag-warn' : 'rt-tag-passive'),
                    title: boundEng !== null
                      ? "You manually selected a target for this session, so the panel no longer follows automatically; click to switch back to this session's bound \"" + boundEng + "\""
                      : "You manually selected a target for this session, so the panel no longer follows automatically (this session has no server-side binding yet)",
                    onClick: boundEng !== null
                      ? () => {
                          manualPickRef.current = null
                          setFollowing(true)
                          setFollowSource('bound')
                          setEng(boundEng); rememberEngagement(boundEng); loadSnapshot(boundEng)
                        }
                      : undefined,
                  }, boundEng !== null ? "Not following:" + boundEng : "Not following · manual")
                : (boundEng !== null && boundEng === eng
                    ? h('span', { className: 'rt-tag rt-tag-live', title: "The panel is following the target bound to the current session: switching sessions switches automatically" }, "Follow session")
                    : (following && followSource === 'title'
                        ? h('span', {
                            className: 'rt-tag rt-tag-live',
                            title: "This session has no storage binding; matched by **session title** (working directory name = unit name) to \"" + eng + "\"",
                          }, "Follow session · by title")
                        : h('span', {
                            className: 'rt-tag rt-tag-passive',
                            title: "The current session has no bound target yet: open a target or let an agent start working, and the panel will switch automatically.",
                          }, "This session has no bound target")))),
          h('select', {
            className: 'rt-input', style: { maxWidth: '170px' }, value: eng || '',
            onChange: (e) => {
              const next = e.target.value
              /* 用户手点 = 摆脱"跟随会话"：这个会话之后就以它为准，
                 同时写回 host 绑定表（下次切回本会话仍是它） */
              manualPickRef.current = sid || ''
              setFollowing(false)
              setFollowSource(null)
              setBoundEng(next)
              setEng(next)
              rememberEngagement(next)
              loadSnapshot(next)
              if (sid !== null) {
                api({ op: 'bindSessionEngagement', session: sid, engagement: next }).catch(() => {})
              }
              /* 同步「当前靶标」：原生 skill 目录按它解析技能根 */
              api({ op: 'activateEngagement', engagement: next, session: sid || undefined }).catch(() => {})
            },
          }, engagements.map((x) => h('option', { key: x.id, value: x.id }, x.name))),
          h('div', { className: 'rt-spacer' }),
          h(VersionBar, null),
          full
            ? h('button', { className: 'rt-btn', title: "Return to the normal sidebar view (or press Esc)", onClick: exitFull }, "Exit fullscreen")
            : null,
          h('button', { className: 'rt-btn', title: "Refresh roster, snapshot, and current page data", onClick: refreshAll }, "Refresh"),
          full ? null : h('button', {
            className: 'rt-btn',
            title: isDesktopShell() ? "Open the full console fullscreen in the current window (Esc to exit)" : "Open the full console in a new browser window",
            onClick: openFull,
          }, "Full view"),
          full ? null : h('button', { className: 'rt-btn', title: "Collapse panel (conversation column returns to full width)", onClick: () => setUI({ open: false }) }, "Collapse")),
        /* 页签栏用标准 tablist/tab 角色：读屏软件据此播报「第几个页签、是否选中」。
           键盘用户 Tab 进来后可用 Enter/Space 切换（由 clickable 提供）。 */
        /* 一级：5 个分区，只切换分组；二级：9 个业务页签，隐藏不属于当前分区的。
           二级全部保留在 DOM 里（display:none），这样键盘/读屏的 tab 语义仍是 9 个，
           测试也能按标签直接点到任意页签。 */
        h('div', { className: 'rt-tabs rt-tabs-groups', role: 'navigation', 'aria-label': "Console sections" },
          TAB_GROUPS.map((g) => {
            const on = activeGroup.key === g.key
            return h('div', Object.assign({}, clickable(() => goTab(g.tabs[0]), { label: g.label }), {
              key: g.key, className: 'rt-tab rt-tab-group' + (on ? ' on' : ''),
              title: "Switch to \"" + g.label + "\" section",
            }), g.label)
          })),
        h('div', { className: 'rt-tabs rt-tabs-sub', role: 'tablist' }, tabs.map((t) => {
          const visible = activeGroup.tabs.indexOf(t[0]) !== -1
          return h('div', Object.assign({}, clickable(() => goTab(t[0]), { label: t[1] }), {
            key: t[0], className: 'rt-tab' + (st.tab === t[0] ? ' on' : ''),
            role: 'tab',
            'aria-selected': st.tab === t[0] ? 'true' : 'false',
            style: visible ? undefined : { display: 'none' },
            title: unreadOf(t[0]) ? t[1] + ": new content; open it and the red dot disappears" : t[1],
          }), t[1], unreadOf(t[0])
            /* 红点是纯视觉信息，给读屏软件一个文字替代 */
            ? h('span', { className: 'rt-tab-dot', 'aria-label': "New content" })
            : null)
        })),
        h('div', { className: 'rt-body' }, h(RtBoundary, { key: st.tab }, body)),
        h('div', { className: 'rt-foot' },
          h('div', { className: 'rt-spacer' }),
          full ? h('span', null, "Press Esc or click \"Exit full view\" in the top-right to return to the sidebar view") : null,
          h('span', null, 'SQLite · ' + (snapshot && snapshot.engagement ? snapshot.engagement.name : '')),
          sid === null
            ? null
            : h('span', { title: "Current session " + sid + (sessionTitle ? "(" + sessionTitle + ")" : '')
                + "; the target shown in the panel comes from:" + (FOLLOW_SOURCE[followSource] || "Unknown") },
                "Session " + sid.slice(0, 8) + (followSource ? ' · ' + (FOLLOW_SOURCE[followSource] || '') : ''))))
    }

    /* ---------------------------------------------------------- 入口按钮 */
    function SidebarButton(props) {
      const st = useUI()
      return h('button', {
        className: 'rt-icon-btn' + (st.open ? ' on' : ''),
        title: "RedTeam Console (persistent right sidebar)",
        onClick: () => setUI({ open: !st.open }),
      }, h('span', { style: { fontSize: 14 } }, '⛨'), props.wide ? h('span', null, 'RedTeam') : null)
    }

    function HeaderButton(props) {
      const st = useUI()
      /* 这个槽位是 session 作用域：props.sessionId 就是当前会话 id（见 DSH 的
         standardProps 目录），而面板在根作用域拿不到它 —— 在这里交给模块级状态。
         放 effect 而不是渲染体：渲染期不产生副作用，晚一帧对面板没有影响。 */
      const sessionId = sessionIdOf(props)
      /* 会话标题 = 工作目录名 = 靶标单位名：绑定表里查不到时靠它反查（见 engagementByTitle） */
      const title = sessionTitleOf(props)
      React.useEffect(() => { setSessionId(sessionId, title) }, [sessionId, title])
      return h('button', {
        className: 'rt-hbtn' + (st.open ? ' on' : ''),
        title: "RedTeam Console (persistent right sidebar)",
        onClick: () => setUI({ open: !st.open }),
      }, '⛨ RedTeam')
    }

    /** 侧栏「全面浏览」：在新浏览器窗口打开完整控制台（当前窗口不受影响）。 */
    function FullButton(props) {
      const desktop = isDesktopShell()
      return h('button', {
        className: 'rt-icon-btn',
        title: desktop
          ? "Full view: open the full console fullscreen in the current window (Esc to exit)"
          : "Full view: open the full console in a new window (current window unaffected; press Esc in the new window to exit)",
        onClick: openFullView,
      }, h('span', { style: { fontSize: 14 } }, '⛶'), props.wide ? h('span', null, "Full view") : null)
    }

    /* ---------------------------------------------------------- 插件入口 */
    /** 唯一硬依赖：槽位注册表。 */
    const inject = ['slots']

    /**
     * 注入样式 + 三处槽位。样式标签与宽度变量随 fiber 卸载一起移除。
     * @param ctx - 客户端根上下文。
     */
    function apply(ctx) {
      const styleTag = document.createElement('style')
      styleTag.setAttribute('data-redteam-ui', '1')
      styleTag.textContent = CSS
      document.head.append(styleTag)

      const widthTag = document.createElement('style')
      widthTag.setAttribute('data-redteam-ui-width', '1')
      widthTag.textContent = ':root{--rt-dock-w:620px}'
      document.head.append(widthTag)
      dockWidthTag = widthTag

      ctx.effect(() => () => {
        styleTag.remove()
        widthTag.remove()
        dockWidthTag = null
      })

      ctx.slots.inject('shell.overlay', () => ctx.slots.register(
        { name: 'shell.overlay', id: 'redteam-console', order: 50 },
        () => h(Panel),
      ))
      ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register(
        { name: 'sidebar.footer.action', id: 'redteam-toggle', order: 50, label: 'RedTeam' },
        (props) => h(SidebarButton, props),
      ))
      ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register(
        { name: 'sidebar.footer.action', id: 'redteam-full', order: 51, label: "Full view" },
        (props) => h(FullButton, props),
      ))
      ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register(
        { name: 'conversation.session.header.utilities', id: 'redteam-header-toggle', order: 50, label: 'RedTeam' },
        () => h(HeaderButton),
      ))
    }

    exports.apply = apply
    exports.inject = inject
    /* 纯函数导出：单测直接验"文件名 / 会话标题 / 靶标名"的匹配规则（见 test/session-root.test.mjs） */
    exports.squashName = squashName
    exports.engagementByTitle = engagementByTitle
    return module.exports
  },
})
