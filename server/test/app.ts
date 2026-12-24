import express, { type Express, type Router } from "express";

/** An app that reads JSON and serves `router` at `base`. */
export function appWith(base: string, router: Router): Express {
  const app = express();
  app.use(express.json());
  app.use(base, router);
  return app;
}
