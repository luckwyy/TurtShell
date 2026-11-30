# 在 Mac 上打包 / 运行

Windows 的 `远程文件管家.exe` 在 macOS 上**不能运行**：它是 Windows 可执行文件（PE 格式），
macOS 只认 `.app` 目录包，而且 Electron 的运行时是按平台分别编译的。
所以要得到 Mac 版，必须在**一台 Mac 上**用同一份源码重新打一次包（Windows 上打不出来）。

好消息是这个程序的代码本身没有平台绑定：主进程里没有任何 `win32` 专用逻辑、不调用本机的
`shell` 命令（`ps` / `ss` / `/proc` 那些都是发给远端 Linux 服务器执行的），界面也不依赖 Windows
窗口特性。所以在 Mac 上打包出来就是原生可用的。

---

## 一、准备（只需做一次）

1. 装 Node.js 20 LTS：<https://nodejs.org/>（下 `.pkg` 安装包，一路下一步即可）
2. 把**源码目录**拷到 Mac，例如 `~/remote-file-manager`
   - 只拷：`src/`、`build/`、`package.json`、`package-lock.json`、`electron-builder.yml`、
     `tsconfig*.json`、`electron.vite.config.*`、`harness/`、`scripts/`（可选；`scripts/make-icon.py` 用于重新生成图标）
   - **不要拷**：`node_modules/`、`out/`、`release/`、`dist-out*/`
     （`node_modules` 里是 Windows 版 Electron，必须重装；`src` 只有 290KB，源码包很小）
3. 在终端里进入目录，装依赖：

```bash
cd ~/remote-file-manager
npm install --registry=https://registry.npmmirror.com
```

## 二、打包

```bash
npm run dist:mac          # 产出 dmg（arm64 + x64 各一个）
# 或者只想要一个免安装的 .app 目录：
npm run dist:mac:dir
```

产物在 `release/`：

- `远程文件管家-0.3.6-mac-arm64.dmg` —— Apple Silicon（M1/M2/M3/M4）用
- `远程文件管家-0.3.6-mac-x64.dmg` —— Intel Mac 用

不确定自己的机器是哪种：左上角  →「关于本机」，看「芯片」一行（Apple M 系 或 Intel）。

## 三、首次打开

包是**未签名**的（没有 Apple 开发者证书，签名要 99 美元/年），macOS 会拦一下：

- 方式一：在「访达」里**右键点图标 → 打开** → 弹窗里再点「打开」，之后就不会再拦
- 方式二（命令行解除隔离标记）：

```bash
xattr -dr com.apple.quarantine "/Applications/远程文件管家.app"
```

如果提示「已损坏，无法打开」，就是没解除隔离，用上面的命令处理即可（不是文件真坏了）。

## 四、Mac 版的数据位置

| 内容 | 路径 |
|---|---|
| 连接列表 | `~/Library/Application Support/remote-file-manager/connections.json` |
| 密码 | 存进系统「钥匙串」，用当前登录用户加密，换机器解不开 |

和 Windows 一样：**换电脑要重新填一次服务器密码**。

## 五、以后发版

改完代码后，同一台 Mac 上再跑一次 `npm run dist:mac` 即可，版本号在 `package.json` 的
`version` 字段里改。
