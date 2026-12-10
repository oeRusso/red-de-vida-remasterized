/*
 * Regresión logística sin dependencias: descenso de gradiente con regularización L2 y
 * variables estandarizadas. Alcanza para unos miles de filas y deja ver los pesos, que es
 * lo que permite explicar cada predicción.
 */

export type Sample = { x: number[]; y: 0 | 1 };

export type LogisticModel = {
  weights: number[];
  bias: number;
  means: number[];
  scales: number[];
};

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

function standardization(rows: number[][]) {
  const columns = rows[0]?.length ?? 0;
  const means = Array.from({ length: columns }, (_, j) => rows.reduce((sum, row) => sum + row[j], 0) / rows.length);
  const scales = means.map((mean, j) => {
    const variance = rows.reduce((sum, row) => sum + (row[j] - mean) ** 2, 0) / rows.length;
    return Math.sqrt(variance) || 1;
  });
  return { means, scales };
}

export const standardize = (model: Pick<LogisticModel, "means" | "scales">, x: number[]) => x.map((value, j) => (value - model.means[j]) / model.scales[j]);

export function train(samples: Sample[], { epochs = 400, learningRate = 0.3, l2 = 0.01 } = {}): LogisticModel {
  if (samples.length === 0) throw new Error("Sin datos para entrenar");
  const { means, scales } = standardization(samples.map((sample) => sample.x));
  const rows = samples.map((sample) => standardize({ means, scales }, sample.x));
  const weights = new Array(means.length).fill(0);
  let bias = 0;

  for (let epoch = 0; epoch < epochs; epoch++) {
    const gradient = new Array(weights.length).fill(0);
    let gradientBias = 0;
    rows.forEach((row, i) => {
      const error = sigmoid(bias + row.reduce((sum, value, j) => sum + value * weights[j], 0)) - samples[i].y;
      row.forEach((value, j) => (gradient[j] += error * value));
      gradientBias += error;
    });
    for (let j = 0; j < weights.length; j++) weights[j] -= learningRate * (gradient[j] / rows.length + l2 * weights[j]);
    bias -= learningRate * (gradientBias / rows.length);
  }
  return { weights, bias, means, scales };
}

export function predict(model: LogisticModel, x: number[]) {
  const row = standardize(model, x);
  return sigmoid(model.bias + row.reduce((sum, value, j) => sum + value * model.weights[j], 0));
}

/** Aporte de cada variable al logit, respecto del donante promedio. Explica la predicción. */
export const contributions = (model: LogisticModel, x: number[]) => standardize(model, x).map((value, j) => value * model.weights[j]);

/** Área bajo la curva ROC: 0,5 es azar, 1 es perfecto. Cuenta empates como medio acierto. */
export function auc(scores: number[], labels: (0 | 1)[]) {
  const positives = scores.filter((_, i) => labels[i] === 1);
  const negatives = scores.filter((_, i) => labels[i] === 0);
  if (positives.length === 0 || negatives.length === 0) return null;
  let wins = 0;
  for (const positive of positives) {
    for (const negative of negatives) wins += positive > negative ? 1 : positive === negative ? 0.5 : 0;
  }
  return wins / (positives.length * negatives.length);
}
