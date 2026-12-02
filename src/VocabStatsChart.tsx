import type { VocabStatsSummary } from "./types";
import { AppLanguage, useT } from "./i18n";

/** Compact 30-day SVG study statistics panel (streak, retention, mastered, 30-day activity). */
export default function VocabStatsChart({
  stats,
  lang = "vi",
}: {
  stats: VocabStatsSummary;
  lang?: AppLanguage;
}) {
  const t = useT(lang);
  const history = stats.history.slice(-30);
  const maxReviews = Math.max(1, ...history.map((d) => d.reviewed));
  const width = 300;
  const height = 56;
  const count = Math.max(1, history.length);
  const gap = 2;
  const barWidth = Math.max(2, (width - gap * (count - 1)) / count);

  const ret7 = stats.retention_7d !== null ? `${stats.retention_7d}%` : "—";
  const ret30 = stats.retention_30d !== null ? `${stats.retention_30d}%` : "—";

  return (
    <details className="vocab-stats-card" open>
      <summary>{t.vocab_stats_30d_title}</summary>
      <div className="vocab-stats-grid">
        <div className="vocab-stat-tile">
          <strong>
            {t.vocab_streak_days(stats.streak_current)} / {t.vocab_streak_days(stats.streak_longest)}
          </strong>
          <span>{t.vocab_stats_streak_pair}</span>
        </div>
        <div className="vocab-stat-tile">
          <strong>
            {ret7} / {ret30}
          </strong>
          <span>{t.vocab_stats_retention_pair}</span>
        </div>
        <div className="vocab-stat-tile">
          <strong>
            {stats.learning_count} / {stats.mastered_count}
          </strong>
          <span>{t.vocab_stats_progress_pair}</span>
        </div>
        <div className="vocab-stat-tile">
          <strong>{stats.today.reviewed}</strong>
          <span>{t.vocab_stats_today_reviews}</span>
        </div>
      </div>

      {history.length > 0 && (
        <div className="vocab-chart-wrap">
          <svg
            className="vocab-chart-svg"
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={t.vocab_stats_30d_title}
          >
            {history.map((day, idx) => {
              const barH =
                day.reviewed > 0
                  ? Math.max(6, Math.round((day.reviewed / maxReviews) * (height - 6)))
                  : 3;
              const x = idx * (barWidth + gap);
              const y = height - barH;
              return (
                <rect
                  key={day.day}
                  x={x}
                  y={y}
                  width={barWidth}
                  height={barH}
                  rx={2}
                  className={day.reviewed > 0 ? "vocab-bar-active" : "vocab-bar-empty"}
                >
                  <title>{`${day.day}: ${day.reviewed} (${day.correct})`}</title>
                </rect>
              );
            })}
          </svg>
          <div className="vocab-chart-axis">
            <span>{history[0]?.day.slice(5)}</span>
            <span>{history[history.length - 1]?.day.slice(5)}</span>
          </div>
        </div>
      )}
    </details>
  );
}
