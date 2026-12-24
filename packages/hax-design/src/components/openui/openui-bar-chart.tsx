import {
  Bar,
  CartesianGrid,
  BarChart as RechartsBarChart,
  XAxis,
  YAxis,
} from "recharts"

import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  getChartColorVarName,
} from "../chart"

export type OpenUIBarChartSeries = {
  dataKey: string
  label: string
}

export type OpenUIBarChartProps = {
  data: Array<Record<string, string | number>>
  series: Array<OpenUIBarChartSeries>
  xAxisKey: string
}

export default function OpenUIBarChart({
  data,
  series,
  xAxisKey,
}: OpenUIBarChartProps) {
  const chartConfig: Record<string, { label: string; color: string }> = {}
  series.forEach((s, index) => {
    chartConfig[s.dataKey] = {
      label: s.label,
      color: `var(--chart-${(index % 5) + 1})`,
    }
  })

  return (
    <ChartContainer config={chartConfig} className="min-h-75 w-full">
      <RechartsBarChart data={data}>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey={xAxisKey}
          tickLine={false}
          tickMargin={10}
          axisLine={false}
        />
        <YAxis tickLine={false} axisLine={false} width={36} />
        <ChartTooltip content={<ChartTooltipContent />} />
        <ChartLegend content={<ChartLegendContent />} />
        {series.map((s) => (
          <Bar
            key={s.dataKey}
            dataKey={s.dataKey}
            fill={`var(${getChartColorVarName(s.dataKey)})`}
            radius={4}
          />
        ))}
      </RechartsBarChart>
    </ChartContainer>
  )
}
