# 插件入口图标怎么换

入口图标 = 插件管理页每行左侧那张图 + 详情页头部那张图。宿主读出图片字节，转成 base64 dataURL 交给前端按 `<img>` 渲染（不是内联 SVG）。

## 结论（已确认，逐条有证据）

1. **不存在 `dsh.icon` / `dsh.bundle.icon` 这类字段。** `dsh` 段只有 `manifestVersion`/`bundle`/`profile`/`client`；`bundle` 段只有 `platforms`/`patch`/`listedByDefault`。
2. 图标只有两个来源：`package.json` **顶层 `icon` 字段**（优先），否则 **`exports` 导出的 `<包名>/icon`** 子路径。
3. 只认 **SVG / PNG / JPEG / WebP**，**≤ 256 KiB**，必须是普通文件。
4. 路径必须**相对**且**留在包内**：绝对路径或带 scheme 的值（`http(s):`）直接报错；导出的图标 realpath 后也必须落在「`package.json` 的 `name` 等于本包」的目录里（防符号链接跑出去）。
5. 字节转成 `data:image/<type>;base64,...`，前端当图片渲染、**不注入为标记**（所以 SVG 里的脚本不会执行）。
6. 一个都没找到就用面板默认图，不报错。

## 证据

下文的 `dsh/` 指 DSH 的安装目录（`npm ls -g @deepseek-ai/dsh` 可以看到它装在哪）。

| 结论 | 证据 |
|---|---|
| 顶层 `icon?: string`，注释写明「相对 manifest 目录、≤256 KiB、realpath 后仍在本目录」 | `dsh/node_modules/@deepseek-ai/dsh-package-manifest/src/types.ts:16` |
| `DshManifest`(dsh 段)、`DshBundleManifest`(dsh.bundle 段) 都没有 icon 字段 | 同上 `types.ts:32-37`、`types.ts:71-78` |
| 上限 `MAX_ICON_BYTES = 256 * 1024`；允许的扩展名/媒体类型表白名单 | `dsh/node_modules/@deepseek-ai/dsh-app-boot/src/package-meta.ts:16`、`:17-20` |
| 先取 manifest 的 `icon`，且必须是相对路径 | 同上 `:25`、`:29-32` |
| 必须留在 manifest 目录内 | `:34-39` |
| 没有才回退到 `<specifier>/icon` 导出 | `:41` |
| 拒绝其它扩展名 / 非普通文件 / 超限 | `:46-53` |
| 产出 `data:<type>;base64,` | `:54` |
| 只有「包根」才读 `package.json`，子路径包只认 `/icon` 导出 | `:162`、`:181` |
| 前端字段语义：dataURL、按图片渲染 | `dsh-package-manifest/src/types.ts:53`；`dsh-host-plugin-inventory/lib/typert.host.js:19` |

## 本插件现状

- `package.json:12` 是 `"exports": { "./icon": "./icon.svg" }`，`package.json:21` 把 `icon.svg` 列进 `files`；**没有**顶层 `icon` 字段 → 走「导出 `./icon`」这条路。
- `icon.svg` 647 字节 SVG，符合全部限制。实测从 web profile 解析 `dsh-fish-page/icon` → 本项目的 `icon.svg`。
- 用 `link:` 装本项目时（`<DSH_HOME>/profiles/<profile>/package.json` 里是 `link:` 路径），所以**改 `icon.svg` 立刻生效、不用重装**；`files` 对链接目录不过滤。

## 怎么换

- 保持文件名：直接覆盖 `icon.svg`。换成别的格式就同步改 `package.json` 的 `exports` 与 `files`（例如 `./icon.png`）。
- 想放别处：在 `package.json` 顶层加 `"icon": "assets/icon.png"`，**优先于** `./icon`；不能绝对路径、不能 URL、必须在包内。
- 形状建议：出 64×64 或 128×128 方图，与现有 `icon.svg` 的 `viewBox="0 0 64 64"` 对齐；≤256 KiB 是硬上限。

## 未验证 / 推测（别当结论）

- **推测**：改完刷新 Web 页面即可看到新图（宿主每次都 `readFileSync` 重读，`:52`，没看到缓存层）；我没有实际打开插件管理页确认。
- **推测**：≥256 KiB 或格式不符时，该插件显示默认图 + 一条元数据诊断（`:192-193` 把 icon 异常收进 `error`，注释称 icon 失败保留文字不回退），UI 实际呈现未实测。
- **未验证**：PNG/WebP 图标的视觉渲染效果没真机确认，只核对了代码路径与格式白名单。

## 提交前注意

仓库里的 `icon.svg` 是**默认图标**（那条蓝色小鱼）。在面板里上传头像会把它改写成内嵌图片的版本，原图备份成 `icon.orig.svg`（已在 `.gitignore` 里）。提交前确认没有把带个人头像的 `icon.svg` 带进去：

```bash
git checkout icon.svg   # 还原成默认图标
```
