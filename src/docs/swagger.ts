import path from "path";
import swaggerJsdoc from "swagger-jsdoc";
import { PORT } from "../config/env";

const definition = {
  openapi: "3.0.3",
  info: {
    title: "Wager Login Service API",
    version: "1.0.0",
    description:
      "API for managing credential verification against the Wager47 login service.",
  },
  servers: [
    {
      url: `http://localhost:${PORT}`,
      description: "Local development server",
    },
  ],
};

const routesGlobs = [
  path.resolve(__dirname, "../routes/*.js"),
  path.resolve(__dirname, "../../src/routes/*.ts"),
];

export const swaggerSpec = swaggerJsdoc({
  definition,
  apis: routesGlobs,
});

