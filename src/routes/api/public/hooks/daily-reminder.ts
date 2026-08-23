import { createFileRoute } from "@tanstack/react-router";
import {
  dailyReminderMethodNotAllowed,
  handleDailyReminderPost,
} from "@/lib/daily-reminder-hook.server";

export const Route = createFileRoute("/api/public/hooks/daily-reminder")({
  server: {
    handlers: {
      GET: dailyReminderMethodNotAllowed,
      POST: ({ request }) => handleDailyReminderPost(request),
      PUT: dailyReminderMethodNotAllowed,
      PATCH: dailyReminderMethodNotAllowed,
      DELETE: dailyReminderMethodNotAllowed,
    },
  },
});
