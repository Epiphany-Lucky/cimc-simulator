# 能力地图

2026-11-15 初始化。新目录 `cimc-simulator` 初始只有目录与已审批范围文档；不修改现有 epiphany 项目。

| 能力 | 处理 | 入口 | 理由与边界 |
|---|---|---|---|
| 需求约束 | 复用 | docs/requirements-approved.md | 用户已授权第一版开发，新增 HTML 网页版与 V1.0 目标（用户最新修订） |
| 硬件资料 | 复用 | ../CIMC2026-research/资料索引.txt | V1四页原理图已核对；固定网络和原排针脚号录入board-v1.json |
| 共享界面 | 新增 | web/index.html, web/styles.css, web/app.js | 新项目没有可用的仿真工作台 |
| 固件内核与外设 | 新增 | engine/ | 不以网页动画替代ARM机器码执行 |
| 桌面容器 | 新增 | desktop/ | 同一HTML用于WebView2与浏览器 |
| 验证固件 | 新增 | firmware/ | 需要可复现的真实机器码链路测试 |
| 自动检查与发布 | 新增 | tests/, scripts/, .github/workflows/ | 建立可重复构建和版本迭代 |
| 笔记本适配 | 修改 | desktop/App.cs, web/styles.css | 按实际监视器工作区/DPI约束窗口，短屏布局不缩小全局字体 |
| 板载ADC | 新增并集成 | engine/adc.py, firmware/adc_probe.c | PC0固定输入；软件触发单次转换，结果来自真实MMIO |
| 板载SPI Flash | 新增并集成 | engine/spiflash.py, firmware/spiflash_probe.c | 复用Unicorn/SPI1/GPIO网络，GD25Q40E轮询指令子集 |
| 固定端点保护 | 修改 | scripts/generate-board-v1.py, engine/simulator.py | 固定网络和H7只读；H6只准两种模式；v1工程迁移和原子拒绝 |
| 原图阅读 | 复用并新增入口 | docs/reference/, web/assets/schematics/, web/app.js | 原始V1 PDF不变，四页渲染预览在侧栏只读查看，复用现有弹窗/静态服务 |
| Windows安装升级卸载 | 新增 | packaging/windows/, scripts/build-windows-installer.ps1 | Inno当前用户安装，固定产品ID；验收独立TestAppId不触碰正式安装 |
| Linux发行与应用菜单 | 新增 | scripts/build-linux.sh, packaging/linux/ | Ubuntu22.04构建onedir、deb、tar；复用原固件内核和浏览器界面 |
| Linux会话生命周期 | 扩展 | engine/desktop_session.py, engine/server.py | 用户级独占锁、当前实例退出校验、180秒无客户端退出；WPF生命周期不变 |
| 软件更新 | 新增并复用界面 | engine/updates.py, web/app.js | 固定GitHub版本源、语义版本比较、缓存；设置内检查和应用内提醒；原外链处理复用 |
| Packages发布 | 扩展 | .github/workflows/packages.yml, packaging/registry/ | 官方GHCR OCI安装文件包，与Release安装文件哈希一致；无长期凭证 |
| 多固件共同烧录 | 新增并复用内核 | engine/firmware_images.py, engine/simulator.py, web/app.js | 多HEX/BIN按实际段共同占用512KiB内部Flash，拒绝真实重叠；无固定槽数，单文件4MiB、集合导出JSON8MiB；复用ARM取指与原外设 |
| 启动向量与真实Bootloader | 扩展 | engine/simulator.py, firmware/boot_probe.c, firmware/app_probe.c, firmware/build-boot-probes.ps1 | 独立启动向量、MSP/VTOR/BX跨镜像跳转，三份Keil产物与SysTick证据；不扩展为FMC在线IAP |
| 工程完整固件恢复 | 扩展 | engine/firmware_images.py, engine/simulator.py, tests/test_multifirmware.py | v3保存完整集合和启动选择，整体预检后提交；v1/v2保持兼容，不保存CPU/RAM/SPI运行快照 |
| 多固件发布与验收证据 | 扩展 | docs/implementation-v0.4.md, docs/validation-v0.4.md, docs/releases/v0.4.0.md, firmware/BOOT_PROBES.md | 区分源码/真实fixture/安装包/在线发布证据；发布验收后清理旧分发附件，保留源码、标签、公告与报告；GHCR仍私有 |
| SysTick指令预算调度 | 修复并扩展 | engine/simulator.py, tests/test_scheduler.py, tests/package_smoke.py | 异常进入/返回在同预算内连续执行；被截断指令不计数；每64条hook与异常边界检查宿主时间片，按剩余周期休眠；真实固件/分块一致性/响应性/冻结包吞吐验证，保持功能模型边界 |

禁区：不改原板固定网络；不猜测未知连线；不把未建模访问当成功；不上传本地密钥、个人目录或未授权第三方完整工程；不承诺已验证任意Keil固件。

| CIMC V2 板卡与真实用户固件 | 扩展 | web/board-v2.json, scripts/generate-board-v2.py, firmware/v2-manifest.json, engine/simulator.py | 五页V2原理图核对、V1同形式接线视图，固定铜线与参考跳线分离、真实Boot/App与跨板工程 |
| 内部 Flash、串口 IRQ 与系统复位 | 新增 | engine/fmc.py, engine/simulator.py | V2 RX/IDLE、FMC锁定/擦写、实际Flash快照、复位；保留V1回归 |
| V2 ADC/DAC | 扩展 | engine/adc.py, engine/v2_devices.py | PC0/VR1、PC2/H7基准、PC1外接参考输入、DAC0 PA4原生引脚、SPI0 GD25Q40E，实际寄存器与工程保存 |
| 应用内更新安装 | 扩展 | engine/self_update.py, engine/updates.py, engine/server.py, desktop/App.cs | 固定发行源、异步下载进度、大小/SHA256、同源会话校验、系统安装与重启；冻结运行环境独立交接及旧辅助进程启动新版回归 |
| 外设位带访问 | 扩展 | engine/simulator.py, firmware/bitband_probe.c, tests/test_bitband.py, tests/package_smoke.py | V1/V2共享字对齐32位外设别名读写，复用真实寄存器与设备副作用；实际HAL用户HEX通过启动/SysTick/LED验收，未知目标和非法访问明确诊断 |
| 全部 TIMER 与引脚事件 | 扩展 | engine/timers.py, engine/simulator.py, firmware/timer_probe.c, tests/test_timers.py | TIMER0～TIMER13按各自位宽/通道建模，复用真实MMIO、AF、接线和NVIC；预分频/影子更新/计数/PWM/捕获/触发由固件驱动 |
| 两种看门狗与复位原因 | 新增 | engine/watchdogs.py, firmware/watchdog_probe.c, tests/test_watchdogs.py, tests/test_watchdog_runtime.py | 既有内核缺少FWDGT/WWDGT，新增独立IRC32K及APB时间基准、锁定/窗口/提前中断/系统复位，复用RCU和真实ARM重新启动 |
| 中断优先级与等待 | 扩展 | engine/simulator.py, tests/test_interrupt_priority.py, tests/test_sleep.py, tests/test_scheduler.py | NVIC分组/屏蔽/抢占及WFI/SLEEPONEXIT，独立虚拟外设时钟与真实CPU指令计数，修正SysTick重装载与1到0事件 |
| 定时器观察界面 | 扩展 | web/index.html, web/app.js, web/styles.css | 底部定时器页读取14实例、通道及SysTick/看门狗状态，实际Keil固件入口复用导入和运行命令 |
| 主题颜色用户偏好 | 扩展 | engine/preferences.py, engine/server.py, web/app.js | 六种强调色通过用户配置保存，浏览器偏好及动态端口启动使用同一颜色设置 |
| 按键短按响应 | 修复并扩展 | web/board-v1.json, scripts/generate-board-v1.py, web/app.js, tests/key_ui_smoke.py | 两板统一功能时钟推进量，真实DEMO2按10ms扫描周期执行；按下/松开串行发送，保留本地即时反馈与鼠标捕获/键盘失焦释放 |
| 串口终端参数 | 扩展 | engine/simulator.py, web/index.html, web/app.js, tests/test_serial_settings.py | 通道级手动参数或自动跟随，读取真实 USART/APB 参数、拦截不匹配的收发、工程保存与旧工程兼容 |
| V1 USART RXNE/IDLE | 扩展 | engine/simulator.py | 复用 V2 已有的接收 FIFO 与 NVIC 模型，验证 V1 上 HAL 接收中断、回显与原轮询发送 |
| PMU 高驱动就绪 | 扩展 | engine/simulator.py, tests/test_bitband.py | V1/V2 共用已有控制位映射及状态读取，覆盖 HAL Over-Drive 启动与控制位复位，无电压上升时序模型 |
| 串口接收 DMA | 新增并复用 NVIC | engine/dma.py, engine/simulator.py, tests/test_dma.py | 两控制器 16 路寄存器与 GD32F470 的 USART/UART 接收请求映射，复用串口线路、真实 SRAM 和 NVIC，支持直接普通/循环接收 |
| 串口工作台分行 | 扩展 | web/app.js, tests/serial_log_ui_smoke.py | 复用已有日志字节和 ID，跨轮询接续同通道 TX，统一文本显示与导出分行 |
| SDIO 与虚拟 TF 卡 | 新增并集成 | engine/sdio.py, engine/simulator.py, engine/server.py, web/app.js | V1/V2 共用原图固定网络及 PE2 检测，ARM 固件经 SDIO 轮询 FIFO 访问会话镜像，工作台支持只读挂载及独立导出 |
| V2 虚拟以太网 | 新增并复用 ARM 内核 | engine/ethernet.py, engine/ethernet_peer.py, engine/simulator.py, web/app.js | 按固定 RMII 连接驱动 LAN8720A，使用 MAC DMA 访问 SRAM，复用 NVIC 与工作台命令。虚拟电脑在内核内提供 ARP、Ping、UDP 探测 |
| 硬件 I2C1 OLED 写入 | 扩展 | engine/i2c_oled.py, engine/simulator.py, tests/test_i2c_oled.py | 复用 OLED 控制器和接线检查，覆盖 PB8/PB9 上 7 位主发送轮询及地址确认 |
| V1/V2 DAC 循环 DMA | 扩展 | engine/v2_devices.py, engine/timers.py, engine/dma.py, tests/test_timer_triggers.py | 复用 TRGO、DMA 流、真实 SRAM 与 NVIC，DAC0 PA4 支持半字循环搬运及欠载标志 |
| 工作台请求排队 | 修复 | engine/simulator.py, tests/test_simulator_lock.py | 用可重入 FIFO 锁序列化机器状态。既有 CPU 运行片段结束后按顺序交接，请求可以取得实时结果 |
| 串口报文收发 | 扩展 | web/serial-composer.js, web/serial-protocols.js, web/app.js | 校赛明文、AA55 和 Modbus RTU 共用现有串口命令与真实 UART。按方向和长度解析原始日志，收发 CRC 使用各自的字节顺序。 |
| 连续运行计时 | 修复 | engine/simulator.py, engine/timers.py, engine/dma.py, tests/test_realtime.py, tests/test_dac_batch.py | 单调时钟校准 HCLK，固件自行配置 SysTick 和中断。TIM6 循环传输按可观察边界批量处理，调试单步保留指令时钟。 |
