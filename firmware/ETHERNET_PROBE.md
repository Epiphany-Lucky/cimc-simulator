# GD32F470 Ethernet 示例固件

CIMC Studio 的 V2.0 网口示例载入本目录的 `ethernet_probe.hex`。固件使用开发板原理图中的 RMII 固定网络，通过 PD3 复位 LAN8720A，通过 MDIO 读取 PHY 标识和链路状态，通过普通四字 DMA 描述符和 IRQ61 收发帧。

固件的 MAC 地址为 `02:00:00:00:00:02`，IPv4 地址为 `192.168.10.2`。在工作台运行固件后，从虚拟对端 `192.168.10.1` 发送 Ping，或向 `192.168.10.2:5000` 发送 UDP，固件应原样返回 UDP 负载。虚拟链路测试覆盖 ARP、ICMP Echo 和 UDP Echo。

## 重新编译

使用 Keil MDK 的 ARM Compiler 5，复用 `keil.sct` 将向量表链接至 `0x08000000`。构建脚本将中间文件放入项目根目录下的 `build/ethernet-probe`。

```powershell
.\firmware\build-ethernet-probe.ps1 -ArmccBin 'D:\Keil\Keil_V5\ARM\ARMCC\bin'
```

仓库中的 HEX 使用 ARM Compiler 5.06 update 7（build 960）生成。SHA-256 为 `5c7234a311b4e296e1f62676fed0c68a8148cb637e5a4e0e577ffc175c85beb9`。C 源码随仓库提供，可用同一链接脚本在 Keil 中重建。

上述摘要对应 Keil 导出的 CRLF 文件。Linux 使用 Git 的 LF 换行版本，文本摘要为 b2f55eb4313524e257bf47ac8ff189025e2d74b8be703c80fd8717143684cc42。两份 HEX 的机器码数据相同，摘要为 8dd9cdcaacb8b3c22e555dfaa53906fb2b9b888f9c137a462c9244225d253ab2。

## 仿真验收

固件在 `0x2001F000` 写入九个 32 位字。按顺序为就绪标志 `0x454E4554`、PHY 标识、PHY 地址、链路状态、接收中断数、发送中断数、ARP 应答数、ICMP 应答数和 UDP 应答数。

```powershell
python -m unittest discover -s tests -p test_ethernet_firmware.py -v
```

寄存器参考见 [GD32F4xx 用户手册](https://www.gd32mcu.com/en/download/6?kw=GD32F4xx) 和 [LAN8720A 数据手册](https://ww1.microchip.com/downloads/aemDocuments/documents/UNG/ProductDocuments/DataSheets/LAN8720A-LAN8720Ai-Data-Sheet-DS00002165.pdf)。
