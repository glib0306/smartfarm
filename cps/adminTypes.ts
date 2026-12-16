// Shapes of the CPS data-source, model-analysis and report endpoints (server/backend/cps/routes/admin.js).
import { Row } from '../server/frontend/src/components/kit';

export interface SourceRow {
  key: string; group: string; name: string; table: string; records: number; last: string | null; last_24h: number | null;
  age_h: number | null; expected_h: number | null; status: 'ok' | 'late' | 'stale' | 'empty';
}
export interface SourcesView {
  sources: SourceRow[];
  sensors: Array<{ kind: string; sensors: number; online: number; simulated: number; last: string | null }>;
  reading_quality: Array<{ quality: string; readings: number }>;
  simulator: boolean;
}

export interface ModelScore {
  kind: string; model: string; crop: string; unit: string | null; n: number; r2: number | null; rmse: number; mae: number; mape: number | null;
  bias: number; coverage: number | null; mean_actual: number;
}
export interface ModelPoint { id: number; crop: string; field: string | null; made_at: string; predicted: number; actual: number; low: number | null; high: number | null; source: string | null }
export interface ModelsView { models: ModelScore[]; pending: Array<{ kind: string; predictions: number }>; points: ModelPoint[] }

export interface CpsReport { key: string; title: string; from: string; to: string; truncated: boolean; columns: Array<{ key: string; label: string }>; rows: Row[] }
