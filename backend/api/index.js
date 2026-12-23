import app from "../dist/app.js";

/**
 * Vercel serverless entrypoint.
 *
 * Only the HTTP app is imported: the Kafka/RabbitMQ/Redis consumers started by
 * `src/server.ts` are long-lived background processes and cannot run inside a
 * serverless function. The app degrades gracefully without them (notifications
 * fall back to direct delivery, product activity feed stays empty).
 */
export default function handler(request, response) {
  return app(request, response);
}
