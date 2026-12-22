# CIMC Studio

**在电脑上运行你的 Keil 固件，给 GD32F470 开发板接线、发串口命令、看中断和外设响应。**

CIMC Studio 是面向 CIMC 工业嵌入式训练的本地仿真工作台，支持 **CIMC V1.0 和 V2.0** 两种板卡。即使手边没有开发板，也能导入编译好的 HEX 或 BIN，从按键点灯练到多固件启动和串口通信。工作台执行 ARM Cortex-M4 机器码，LED、OLED 和串口输出由正在运行的固件产生。

[**下载 V1.0.2 正式版**](https://github.com/Epiphany-Lucky/cimc-simulator/releases/tag/v1.0.2) · [快速上手](docs/quick-start.md) · [安装与更新](docs/install.md) · [版本公告](docs/releases/v1.0.2.md) · [测试记录](docs/validation-v1.0.2.md)

![V1.0.0 工作台正在运行示例固件，左侧是排针和可编辑跳线，右侧 OLED 显示 PC0 的采样值](docs/screenshots/workbench-v1.png)

这张图里，PC0 输入为 **2.475 V**。固件完成一次 12 位 ADC 转换后，旋钮旁显示 `3071 / 4095`，OLED 上也显示 `ADC 3071`。你可以拖动旋钮，检查自己写的采样、换算和显示代码能否得到相同结果。

## 下载与启动

Windows 用户首次使用建议选择安装版。五种发行包都带有本地仿真内核，运行自带示例无需安装 Keil、Python 或串口驱动。

| 使用环境 | V1.0.2 下载 | 启动方式 |
| --- | --- | --- |
| Windows 10 / 11 x64 | [安装版 EXE](https://github.com/Epiphany-Lucky/cimc-simulator/releases/download/v1.0.2/CIMC-Studio-1.0.2-Setup-x64.exe) | 安装后从开始菜单打开 CIMC Studio |
| Windows 免安装 | [便携版 ZIP](https://github.com/Epiphany-Lucky/cimc-simulator/releases/download/v1.0.2/CIMC-Studio-1.0.2-win-x64.zip) | 完整解压，运行 `CIMC-Studio.exe` |
| Windows 浏览器 | [HTML 本地包](https://github.com/Epiphany-Lucky/cimc-simulator/releases/download/v1.0.2/CIMC-Studio-1.0.2-html-local.zip) | 完整解压，双击 `Open-Web.cmd`，保留启动窗口 |
| Ubuntu 22.04+ / Debian 12+ amd64 | [安装版 DEB](https://github.com/Epiphany-Lucky/cimc-simulator/releases/download/v1.0.2/cimc-studio_1.0.2_amd64.deb) | 在下载目录执行 `sudo apt install ./cimc-studio_1.0.2_amd64.deb` |
| Linux x64 免安装 | [便携版 TAR.GZ](https://github.com/Epiphany-Lucky/cimc-simulator/releases/download/v1.0.2/CIMC-Studio-1.0.2-linux-x64.tar.gz) | 在 Linux 下解压，进入目录运行 `./cimc-studio` |

Windows 桌面版使用 WebView2，缺少运行库时会改用系统浏览器。Linux 版在系统默认浏览器中打开。网页和桌面版都由本机内核运行固件，直接打开 `index.html` 无法启动仿真。

使用 0.5 及以上版本时，可在 **设置 → 检查更新** 中下载，软件会核对文件大小和 SHA-256。先保存工程并导出需要保留的卡镜像，再安装更新。发行包未进行商业代码签名，手动下载时请核对 [SHA-256 校验清单](https://github.com/Epiphany-Lucky/cimc-simulator/releases/download/v1.0.2/SHA256SUMS-1.0.2.txt)。

## 第一个实验，按下按键让灯亮起来

1. 选择 **V1.0**，点击 **载入示例固件**。工作台会载入 Keil 编译的示例和 12 条 LED、KEY 跳线。若已有自己的接线，请先保存工程。
2. 点击 **运行**，等待 OLED 出现画面。在 **串口终端 → USB · CH340** 可以看到 `OLED READY` 和 `FLASH JEDEC C84013`。
3. 启动时 LED1 亮。按住 **KEY2** 或键盘上的 `2`，看到 LED1 熄灭、LED2 点亮后松开。OLED 显示 `KEY COUNT 001`。拖动 ADC 旋钮，再看采样值如何变化。
4. 在串口终端选择 **原始收发 → ASCII**，取消勾选「换行」。分别发送 `L` 翻转 LED、`A` 读取 ADC 值、`C` 清空计数。

接下来可以试一个接线实验。在「我的接线」中删除一条 LED 跳线，然后重新接回原来的 GPIO。观察同一份固件在两种接线下的区别。板载固定网络按原理图锁定，示例跳线可以修改。

## 换成自己的工程

在 Keil 中编译工程，选择与目标板相符的 V1.0 或 V2.0，在「固件」卡片导入文件。**HEX 自带地址，BIN 需要填写实际链接地址**。主程序通常从 `0x08000000` 启动，使用 Bootloader 时应核对每个应用的起始地址。

| 要验证的内容 | 在工作台里怎么做 |
| --- | --- |
| GPIO、按键和显示 | 对照内置原理图接 LED、KEY 跳线，观察输入电平、LED 和 OLED 像素，可导出 OLED 画面 |
| ADC、DAC 和 DMA | 调节模拟输入，检查固件采样结果。DAC 输出由 PA4 和固件寄存器配置决定，支持定时器触发和循环 DMA |
| 定时器与中断 | 在「定时器」查看 TIMER0～13 的计数、预分频、重装载值、PWM、输入捕获和中断标志，以及 SysTick、两类看门狗 |
| 串口通信 | 选择通道和串口参数，跟随固件或手动设置波特率等参数，测试接收中断、空闲中断、接收 DMA 与协议应答 |
| 存储 | 查看 GD25Q40E 读写与擦除计数，挂载虚拟 TF 卡镜像，让固件通过 SDIO 读写扇区 |
| 多固件启动 | 在「多固件」中添加引导程序和应用，指定启动向量，检查串口输出及应用跳转 |
| V2 虚拟网口 | 用内置虚拟电脑发起 Ping、发送 UDP，查看 ARP、ICMP 和 UDP 帧及方向 |

### 让串口终端帮你组帧

在 **串口终端 → 串口协议** 选择原始收发、自定义协议或 Modbus RTU。自定义协议支持「明文」和「校赛报文」两种模式。选择校赛报文后，可以填写设备 ID、RTC、变比、阈值、波特率或自定义载荷，生成 AA55 报文。Modbus RTU 支持功能码 `01`、`02`、`03`、`04`、`05`、`06`、`0F`、`10`。

例如，读取从站 1 的第一个保持寄存器，选择 `03`，填起始地址 `0`、数量 `1`，终端会生成 `01 03 00 00 00 01 84 0A`。下图中的测试固件返回 `0x0A34`，终端显示原始字节、解析结果和 CRC 校验状态。

![Modbus RTU 读取保持寄存器的发送预览和固件应答](docs/screenshots/modbus-rtu.png)

工作台充当上位机，**应答由固件实现**。换成自己的程序时，要先确认固件支持对应命令以及串口通道。V1 的 RS232 和 RS485 共用 USART1，切换终端标签后还要检查 H6 接口选择。[串口与接线说明](docs/quick-start.md#配置串口终端)

### 检查 1 ms 定时是否正确

打开 **定时器**，先看 SysTick 的配置周期，再看本次运行的平均速率。以 168 MHz HCLK 为例，SysTick 直接使用内核时钟且 `RELOAD = 167999` 时，配置周期为 1 ms。面板显示 `1.000×` 代表仿真 1 秒约耗时 1 秒。

V1.0.0 在连续运行时用电脑的单调时钟校准仿真时间。暂停期间停止计时，单步调试保留固定指令步长。**中断计数正常，前台任务仍可能晚执行**。例如整屏刷新 OLED 会占用主循环。排查时可对照 1000 次中断的总耗时和任务实际执行次数，避免把界面刷新间隔当作中断周期。[计时方法与实测结果](docs/validation-v1.0.0.md)

想检查定时器中断链路，可先保存工程，点击「载入定时器验证固件」并运行。14 个定时器的中断处理程序执行成功后，串口输出 `ALL14 TIMER IRQ OK`，LED1、LED3、LED5、LED6 点亮。

### 在 V2 上跑通虚拟网口

选择 **V2.0 → 网口 → 载入网口示例**，接通「虚拟网线」并运行。虚拟电脑使用 `192.168.10.1`，示例固件使用 `192.168.10.2`。先点 **Ping**，再向 UDP 端口 `5000` 发送一段文字，核对回包是否与发送内容一致。

![虚拟电脑向 V2 固件发送中文 UDP 数据，收到相同文本和 ICMP 应答](docs/screenshots/ethernet-v2.png)

数据帧只在本地仿真环境内流转，当前支持 ARP、ICMP Echo 和 UDP，不桥接真实网卡。[网口示例与 Keil 编译说明](firmware/ETHERNET_PROBE.md)

<details>
<summary><b>进阶实验 · 用 Bootloader 启动两个独立应用</b></summary>

先保存当前工程。在 V1「多固件」中移除待烧录列表里已有的镜像，添加下列三个 BIN 文件，按表分别填写装载地址。选择 Bootloader 为启动项，点击「一次烧录」后运行。CH340 输出 `BOOT READY` 后发送 ASCII 字符 `1` 或 `2`。

| 随包固件 | BIN 链接地址 | 预期结果 |
| --- | --- | --- |
| `firmware/bootloader_probe.bin` | `0x08000000` | 等待选择应用 |
| `firmware/app_a_probe.bin` | `0x08010000` | 输出 `APP A READY`，PD10 为高 |
| `firmware/app_b_probe.bin` | `0x08020000` | 输出 `APP B READY`，PD11 为高 |

将 PD10、PD11 分别连到 LED1、LED2，便可观察应用启动。要试另一个应用，请复位后重新运行，等 `BOOT READY` 出现再发送另一个数字。文件也有 HEX 版本。[示例源码与验证说明](firmware/BOOT_PROBES.md)

镜像数量取决于容量。各文件的有效字节须落在内部 Flash 的 `0x08000000` 至 `0x0807FFFF` 内，且不能重叠。稀疏 HEX 留出的地址空洞可装入其他文件。每个原始文件最多 4 MiB，编码后的固件集合 JSON 最多 8 MiB，普通 HTTP 请求体上限为 16 MiB。

V2 可直接载入「V2 Bootloader + App」示例。首次启动会执行较长的软件 I²C 初始化，可能需要数分钟。可以通过指令数判断程序是否仍在推进，待 RS485 收到心跳后再读取版本和输入电压。

</details>

## 保存工程和排查问题

| 常见问题 | 处理方法 |
| --- | --- |
| 换电脑后怎样继续实验？ | 导出 v3 工程 JSON，带上固件集合、启动地址、接线、串口参数和模拟输入。导入后点击「运行」，固件从选定向量启动。CPU 寄存器、RAM 和外置 SPI Flash 会话数据不会恢复。旧版 v1/v2 工程还需保留原始固件。 |
| 怎样保存 TF 卡上的文件？ | 关闭前单独[导出卡镜像](docs/quick-start.md#使用虚拟-tf-卡)。虚拟 TF 卡使用 SDSC 寻址，支持 SDIO 1 位和 4 位轮询，镜像上限 128 MiB。 |
| 运行中止在哪里排查？ | 打开「诊断」，记录程序计数器、出错地址和访问类型，对照 Keil 的 MAP 文件定位代码。查看是否访问了尚未建模的寄存器。 |
| 为什么短按偶尔没反应？ | 启动时示例会先刷新 OLED，再轮询按键。若一次短按恰好落在两次扫描之间，固件可能读不到。按住直到灯态改变，再松开。 |
| 串口没有应答怎么办？ | 先查通道、接线、波特率、数据位和收发方向，再核对命令格式与 CRC。二进制报文需要 8 位数据位。V2 的升级命令在「原始收发」中。 |

CIMC Studio 用于固件功能验证和教学训练。运行速度受主机负载影响，仿真不保证逐周期精度。电气特性、总线物理时序和最终硬件行为需要实板验证。[板卡资料与建模依据](docs/hardware-evidence.md)

<details>
<summary><b>开发者 · 从源码运行、测试与打包</b></summary>

界面采用 HTML、CSS 和 JavaScript，Windows 桌面宿主使用 WPF 与 WebView2，Python 内核通过 Unicorn 执行 Cortex-M4 机器码。示例固件和编译信息位于 [firmware](firmware/)。

在 Windows x64 开发环境中安装 Python 3.13、.NET SDK 10 和 Node.js，然后在仓库根目录执行以下命令。网页启动后在浏览器打开 `http://127.0.0.1:8765`。

```powershell
powershell -File scripts/setup.ps1 -Testing
powershell -File scripts/start-web.ps1
```

也可以用 `dotnet run --project desktop/CimcLab.csproj` 启动桌面窗口。在独立终端运行测试。

```powershell
.venv/Scripts/python.exe -m unittest discover -s tests -v
node --test tests/serial_protocols.test.cjs
```

Windows 打包还需要 Visual Studio C++ 构建工具。运行 `scripts/build.ps1` 后用 `scripts/build-windows-installer.ps1` 生成安装器。Ubuntu 22.04 amd64 使用 Python 3.13 安装 `engine/requirements.txt` 和 `requirements-dev.txt` 后运行 `bash scripts/build-linux.sh 1.0.2`。详细操作见 [安装说明](docs/install.md) 和 [构建工作流](.github/workflows/ci.yml)。

公开下载请使用 GitHub Releases。仓库关联的 Windows 和 Linux [GitHub Packages](docs/install.md#github-packages) 需要读取权限。新版通过安装、升级和文件校验后会清理被替代的旧安装包，保留源码标签、公告和验收记录。

</details>

[更新历史](CHANGELOG.md) · [历次发布](https://github.com/Epiphany-Lucky/cimc-simulator/releases) · [反馈问题](https://github.com/Epiphany-Lucky/cimc-simulator/issues) · [第三方软件说明](THIRD_PARTY_NOTICES.md)

CIMC Studio 是独立开发的训练工具，与赛事主办方无隶属关系。
