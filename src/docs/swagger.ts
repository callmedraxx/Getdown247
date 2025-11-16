import path from "path";
import swaggerJsdoc from "swagger-jsdoc";
import { PORT, SERVER_URL } from "../config/env";

const servers = [
  {
    url: `http://localhost:${PORT}`,
    description: "Local development server",
  },
];

// Add production server if SERVER_URL is provided
if (SERVER_URL) {
  servers.push({
    url: SERVER_URL,
    description: "Production server",
  });
}

// Always add relative URL option - works with any host/IP
// Swagger UI will use the current host and port
servers.push({
  url: "/",
  description: "Current server (uses current host/IP)",
});

const definition = {
  openapi: "3.0.3",
  info: {
    title: "Wager Login Service API",
    version: "1.0.0",
    description:
      "API for managing credential verification against the Wager47 login service.",
  },
  servers,
};

const routesGlobs = [
  path.resolve(__dirname, "../routes/*.js"),
  path.resolve(__dirname, "../../src/routes/*.ts"),
];

export const swaggerSpec = swaggerJsdoc({
  definition,
  apis: routesGlobs,
});

