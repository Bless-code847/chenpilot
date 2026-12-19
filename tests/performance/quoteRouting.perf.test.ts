import {
  generateQuoteDigest,
  verifyQuoteDigest,
  validateQuoteCommitment,
  QuoteCommitmentPayload,
} from "../../src/domain/quotes/quoteCommitment";
import {
  validateCostComponents,
  buildApprovalBreakdown,
} from "../../src/domain/quotes/costComponents";
import { Path } from "../../src/domain/routing/path";
import { Asset } from "../../src/domain/assets/asset";
import type { AssetProps } from "../../src/domain/assets/asset";
import { AssetAmount } from "../../src/domain/assets/assetAmount";
import { performanceTestRunner } from "./utils/PerformanceTestRunner";
import { PERFORMANCE_BASELINES } from "./config/performanceBaselines";
import { QUOTE_ROUTING_DATASETS } from "./fixtures/benchmarkDatasets";
import { trendRecorder } from "./utils/TrendRecorder";

describe("Quote & Routing Flow Benchmarks & Regression Budgets", () => {
  beforeAll(() => {
    performanceTestRunner.clear();
  });

  afterAll(() => {
    const report = performanceTestRunner.generateReport();
    console.log("\n" + report);
    trendRecorder.saveReport(performanceTestRunner.getResults());
  });

  describe("Quote Commitment (SDK quote path)", () => {
    const payload = QUOTE_ROUTING_DATASETS.quoteCommitment as QuoteCommitmentPayload;
    const approvedDigest = generateQuoteDigest(payload);

    it("should compute quote commitment digests within budget", async () => {
      const result = await performanceTestRunner.runTest(
        "QuoteRouting: Quote Commitment Digest (SHA-256 canonical JSON)",
        () => {
          for (let i = 0; i < 20; i++) {
            generateQuoteDigest(payload);
          }
        },
        {
          iterations: 50,
          warmupIterations: 5,
          threshold: PERFORMANCE_BASELINES.quoteRouting.quoteDigest,
        }
      );

      expect(result.passed).toBe(true);
      expect(result.statistics.p95).toBeLessThanOrEqual(
        PERFORMANCE_BASELINES.quoteRouting.quoteDigest.p95!
      );
    });

    it("should verify quote digests within budget", async () => {
      const result = await performanceTestRunner.runTest(
        "QuoteRouting: Quote Digest Verification",
        () => {
          for (let i = 0; i < 20; i++) {
            verifyQuoteDigest(approvedDigest, payload);
          }
        },
        {
          iterations: 50,
          warmupIterations: 5,
          threshold: PERFORMANCE_BASELINES.quoteRouting.quoteDigest,
        }
      );

      expect(result.passed).toBe(true);
      expect(verifyQuoteDigest(approvedDigest, payload)).toBe(true);
    });

    it("should run the fail-closed commitment gate within budget", async () => {
      const result = await performanceTestRunner.runTest(
        "QuoteRouting: validateQuoteCommitment (deadline + drift gate)",
        () => {
          for (let i = 0; i < 20; i++) {
            validateQuoteCommitment(approvedDigest, payload);
          }
        },
        {
          iterations: 50,
          warmupIterations: 5,
          threshold: PERFORMANCE_BASELINES.quoteRouting.commitmentValidation,
        }
      );

      expect(result.passed).toBe(true);
      expect(result.statistics.p95).toBeLessThanOrEqual(
        PERFORMANCE_BASELINES.quoteRouting.commitmentValidation.p95!
      );
    });

    it("should enforce decomposed cost components within budget", async () => {
      const { values, limits } = QUOTE_ROUTING_DATASETS.costComponents;

      const result = await performanceTestRunner.runTest(
        "QuoteRouting: Cost Component Validation + Approval Breakdown",
        () => {
          for (let i = 0; i < 20; i++) {
            validateCostComponents(values, limits);
            buildApprovalBreakdown(values, limits);
          }
        },
        {
          iterations: 50,
          warmupIterations: 5,
          threshold: PERFORMANCE_BASELINES.quoteRouting.costComponentEnforcement,
        }
      );

      expect(result.passed).toBe(true);
      expect(result.statistics.p95).toBeLessThanOrEqual(
        PERFORMANCE_BASELINES.quoteRouting.costComponentEnforcement.p95!
      );
    });
  });

  describe("Multi-Hop Routing (SDK routing path)", () => {
    const spec = QUOTE_ROUTING_DATASETS.routePath;

    function buildPath(): Path {
      const sourceAsset = Asset.create(spec.nodes[0].asset as AssetProps);
      const destinationAsset = Asset.create(
        spec.nodes[spec.nodes.length - 1].asset as AssetProps
      );
      const nodes = spec.nodes.map((n) => ({
        asset: Asset.create(n.asset as AssetProps),
        amount: n.amount,
        price: n.price,
      }));
      const edges = spec.edges.map((e, i) => ({
        from: nodes[i].asset,
        to: nodes[i + 1].asset,
        price: e.price,
        liquidity: e.liquidity,
        exchangeId: e.exchangeId,
      }));
      return new Path(
        "bench-path-1",
        AssetAmount.create(sourceAsset, spec.sourceAmount),
        AssetAmount.create(destinationAsset, spec.destinationAmount),
        nodes,
        edges,
        spec.totalFee,
        spec.estimatedTime,
        new Date().toISOString(),
        new Date().toISOString(),
        1
      );
    }

    it("should evaluate multi-hop path metrics within budget", async () => {
      const path = buildPath();

      const result = await performanceTestRunner.runTest(
        "QuoteRouting: Multi-Hop Path Evaluation (price impact, hops, serialization)",
        () => {
          for (let i = 0; i < 50; i++) {
            path.getPriceImpact();
            path.getHopCount();
            path.toString();
          }
        },
        {
          iterations: 50,
          warmupIterations: 5,
          threshold: PERFORMANCE_BASELINES.quoteRouting.pathEvaluation,
        }
      );

      expect(result.passed).toBe(true);
      expect(result.statistics.p95).toBeLessThanOrEqual(
        PERFORMANCE_BASELINES.quoteRouting.pathEvaluation.p95!
      );
    });

    it("should construct route paths from asset specs within budget", async () => {
      const result = await performanceTestRunner.runTest(
        "QuoteRouting: Route Path Construction (Asset/AssetAmount/Path)",
        () => {
          buildPath();
        },
        {
          iterations: 30,
          warmupIterations: 3,
          threshold: PERFORMANCE_BASELINES.quoteRouting.pathEvaluation,
        }
      );

      expect(result.passed).toBe(true);
    });
  });
});
