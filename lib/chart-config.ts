// Chart configuration with theme-aware colors.
// Recharts props don't resolve CSS variables reliably, so the Allo chart tokens are mirrored here.
// Source: allo-design-system src/tokens.css + src/tokens-dark.css (--color-chart-*, --color-line*,
// --color-neutral-*). Keep in sync with styles/allo/.

export const chartColors = {
  light: {
    primary: "#009a5c", // chart-1 (chart-positive)
    secondary: "#007149", // chart-seq-4, deeper green for the end of line gradients
    muted: "#c0cbc7", // neutral-30
    strong: "#516862", // neutral-70 (text-secondary), a neutral series drawn as a line
    grid: "#f3f7f6", // line-subtle (chart-grid)
    text: "#6f8580", // neutral-60 (chart-label)
    background: "#ffffff", // neutral-0
    success: "#12b86a", // status-success
    area: "rgba(0, 154, 92, 0.15)",
  },
  dark: {
    primary: "#27a86d", // chart-1 dark
    secondary: "#4cbd88", // chart-seq-4 dark
    muted: "#525554", // neutral-30 dark
    strong: "#adb2b0", // neutral-70 dark
    grid: "#1e2120", // line-subtle dark
    text: "#9ba09e", // neutral-60 dark
    background: "#0d0f0e", // neutral-0 dark
    success: "#28b76d", // status-success dark
    area: "rgba(39, 168, 109, 0.2)",
  },
} as const;

// Helper to get colors based on theme
export function getChartColors(isDark: boolean) {
  return isDark ? chartColors.dark : chartColors.light;
}

// Chart theme config for consistent styling
export const chartConfig = {
  style: {
    fontSize: 11,
    fontFamily: "inherit",
  },
  axis: {
    tickLine: false,
    axisLine: false,
  },
  grid: {
    strokeDasharray: "3 3",
    strokeOpacity: 1,
  },
  tooltip: {
    cursor: { strokeDasharray: "3 3" },
  },
} as const;
