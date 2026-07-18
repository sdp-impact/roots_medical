import { Fragment } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';

import { colors, radius, spacing } from '@/theme';
import { AppText } from './AppText';

// A minimal, dependency-free bar chart built on react-native-svg (already a
// project dependency since Phase 6's signature capture) — deliberately not
// a full charting library. Supports one or two series per bar (e.g.
// completed vs cancelled) since that covers every Phase 8 dashboard chart.
export interface BarChartSeries {
  label: string;
  value: number;
}

export interface BarChartDualSeries {
  label: string;
  primary: number;
  secondary: number;
}

const CHART_HEIGHT = 140;
const BAR_GAP = 6;

interface SimpleBarChartProps {
  title: string;
  data: BarChartSeries[];
  emptyLabel?: string;
  color?: string;
}

export function SimpleBarChart({ title, data, emptyLabel = 'No data for this period.', color = colors.maroon }: SimpleBarChartProps) {
  const max = Math.max(1, ...data.map((d) => d.value));
  const barWidth = Math.max(8, Math.min(40, 280 / Math.max(1, data.length) - BAR_GAP));
  const chartWidth = data.length * (barWidth + BAR_GAP);

  return (
    <View style={styles.card}>
      <AppText variant="label">{title.toUpperCase()}</AppText>
      {data.length === 0 || max === 0 ? (
        <AppText variant="bodyMuted" style={styles.emptyText}>
          {emptyLabel}
        </AppText>
      ) : (
        <View style={styles.chartRow}>
          <Svg width={chartWidth} height={CHART_HEIGHT}>
            {data.map((d, index) => (
              <Rect
                key={d.label + index}
                x={index * (barWidth + BAR_GAP)}
                y={CHART_HEIGHT - (d.value / max) * CHART_HEIGHT}
                width={barWidth}
                height={Math.max((d.value / max) * CHART_HEIGHT, d.value > 0 ? 2 : 0)}
                rx={2}
                fill={color}
              />
            ))}
          </Svg>
        </View>
      )}
      {data.length > 0 ? (
        <View style={[styles.labelRow, { width: chartWidth }]}>
          {data.map((d, index) => (
            <AppText key={d.label + index} variant="caption" style={[styles.axisLabel, { width: barWidth + BAR_GAP }]}>
              {d.label}
            </AppText>
          ))}
        </View>
      ) : null}
    </View>
  );
}

interface SimpleDualBarChartProps {
  title: string;
  data: BarChartDualSeries[];
  primaryLabel: string;
  secondaryLabel: string;
  primaryColor?: string;
  secondaryColor?: string;
  emptyLabel?: string;
}

export function SimpleDualBarChart({
  title,
  data,
  primaryLabel,
  secondaryLabel,
  primaryColor = colors.success,
  secondaryColor = colors.danger,
  emptyLabel = 'No data for this period.',
}: SimpleDualBarChartProps) {
  const max = Math.max(1, ...data.map((d) => Math.max(d.primary, d.secondary)));
  const groupWidth = Math.max(16, Math.min(48, 300 / Math.max(1, data.length) - BAR_GAP));
  const barWidth = (groupWidth - 2) / 2;
  const chartWidth = data.length * (groupWidth + BAR_GAP);

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <AppText variant="label">{title.toUpperCase()}</AppText>
        <View style={styles.legendRow}>
          <View style={styles.legendItem}>
            <View style={[styles.legendDot, { backgroundColor: primaryColor }]} />
            <AppText variant="caption">{primaryLabel}</AppText>
          </View>
          <View style={styles.legendItem}>
            <View style={[styles.legendDot, { backgroundColor: secondaryColor }]} />
            <AppText variant="caption">{secondaryLabel}</AppText>
          </View>
        </View>
      </View>
      {data.length === 0 || max === 0 ? (
        <AppText variant="bodyMuted" style={styles.emptyText}>
          {emptyLabel}
        </AppText>
      ) : (
        <View style={styles.chartRow}>
          <Svg width={chartWidth} height={CHART_HEIGHT}>
            {data.map((d, index) => (
              <Fragment key={d.label + index}>
                <Rect
                  x={index * (groupWidth + BAR_GAP)}
                  y={CHART_HEIGHT - (d.primary / max) * CHART_HEIGHT}
                  width={barWidth}
                  height={Math.max((d.primary / max) * CHART_HEIGHT, d.primary > 0 ? 2 : 0)}
                  rx={2}
                  fill={primaryColor}
                />
                <Rect
                  x={index * (groupWidth + BAR_GAP) + barWidth + 2}
                  y={CHART_HEIGHT - (d.secondary / max) * CHART_HEIGHT}
                  width={barWidth}
                  height={Math.max((d.secondary / max) * CHART_HEIGHT, d.secondary > 0 ? 2 : 0)}
                  rx={2}
                  fill={secondaryColor}
                />
              </Fragment>
            ))}
          </Svg>
        </View>
      )}
      {data.length > 0 ? (
        <View style={[styles.labelRow, { width: chartWidth }]}>
          {data.map((d, index) => (
            <AppText key={d.label + index} variant="caption" style={[styles.axisLabel, { width: groupWidth + BAR_GAP }]}>
              {d.label}
            </AppText>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.panel,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.divider,
    padding: spacing.lg,
    marginBottom: spacing.md,
  },
  chartRow: {
    marginTop: spacing.md,
  },
  labelRow: {
    flexDirection: 'row',
    marginTop: spacing.xs,
  },
  axisLabel: {
    fontSize: 9,
    textAlign: 'center',
  },
  emptyText: {
    marginTop: spacing.sm,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  legendRow: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  legendDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
});
