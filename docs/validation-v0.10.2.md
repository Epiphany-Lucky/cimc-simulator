# CIMC Studio 0.10.2 验收记录

使用 `tests/test_i2c_oled.py` 验证地址确认和命令、像素写入。其中 V2 经过 PB8、PB9 的原理图网络及 OLED 电源路径，V1 继续覆盖地址错误、复用配置错误和 I2C1 复位。

以 DEMO8 的硬件 I2C1 驱动复核实机码的面板写入。此前完整实验的公共外设路径见 [0.10.1 记录](validation-v0.10.1.md)。
