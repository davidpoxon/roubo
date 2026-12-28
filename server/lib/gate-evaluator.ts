// Re-export shim. The verify-gate evaluator lives in `shared/gate-evaluator.ts`,
// and this module keeps every `server/lib/gate-evaluator` importer compiling.
export * from "@roubo/shared/gate-evaluator";
