import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { NotificationSoundProvider } from "@/components/notification-sound";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async () => {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) throw redirect({ to: "/auth" });
    return { user: data.user };
  },
  component: AuthenticatedApp,
});

function AuthenticatedApp() {
  const { user } = Route.useRouteContext();
  return (
    <NotificationSoundProvider key={user.id} userId={user.id}>
      <Outlet />
    </NotificationSoundProvider>
  );
}
