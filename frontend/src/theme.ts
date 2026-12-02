import type { ThemeConfig } from "antd";
export const theme: ThemeConfig = {
  token: {
    colorBgLayout: "#F1F0EC",
    colorBgContainer: "#FAF8F4",
    colorBgElevated: "#F6F5F1",
    colorBorder: "#DCDDD7",
    colorText: "#252B35",
    colorTextSecondary: "#606875",
    colorPrimary: "#3158C6",
    colorSuccess: "#287D50",
    colorWarning: "#A86B17",
    colorError: "#B93838",
    borderRadius: 6,
    controlHeight: 32,
    fontSize: 13,
    fontFamily: "Inter, Segoe UI, sans-serif",
    fontFamilyCode: "JetBrains Mono, Consolas, monospace",
  },
  components: {
    Table: { cellPaddingBlockSM: 8, headerBg: "#F6F5F1" },
    Menu: {
      itemBg: "transparent",
      subMenuItemBg: "transparent",
      itemSelectedBg: "#DCE3F2",
      itemHeight: 32,
    },
    Layout: {
      siderBg: "#E9E8E3",
      lightSiderBg: "#E9E8E3",
      headerBg: "#FAF8F4",
    },
  },
};
