/**
 * Sidebar & mobile drawer reminder-notifications toggle (manual ON/OFF control).
 * Surfaces exact state: enabled, off, blocked, unsupported, pending, or expired.
 */

import * as React from "react";
import { Bell, BellOff } from "lucide-react";
import { toast } from "sonner";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HEADER_ICON, HEADER_ICON_BUTTON } from "@/components/hawkbucks/header-controls";
import { useReminderNotifications } from "@/hooks/use-reminder-notifications";
import { unsupportedMessageKey } from "@/lib/reminders";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

export function ReminderToggle({ className }: { className?: string | undefined }) {
  const { t } = useI18n();
  const { state, busy, toggle } = useReminderNotifications();

  const enabled = state === "on";
  const blocked = state === "blocked";
  const unsupported = state === "unsupported";
  const pending = state === "pending";
  const expired = state === "expired";
  const loading = state === "loading";

  const label = enabled
    ? t("notifications.disableLabel")
    : pending
      ? t("notifications.pendingLabel")
      : blocked
        ? t("notifications.blockedLabel")
        : unsupported
          ? t("notifications.unsupportedLabel")
          : expired
            ? t("notifications.expiredLabel")
            : t("notifications.enableLabel");

  const statusKey =
    state === "on"
      ? ("enabled" as const)
      : state === "blocked"
        ? ("blocked" as const)
        : state === "unsupported"
          ? ("unsupported" as const)
          : state === "expired"
            ? ("expired" as const)
            : state === "pending"
              ? ("pending" as const)
              : null;

  const handleClick = React.useCallback(
    async (event: React.MouseEvent) => {
      event.stopPropagation();
      if (busy || loading || pending) return;
      if (unsupported) {
        toast.error(
          unsupportedMessageKey() === "unsupportedInstallHint"
            ? t("notifications.unsupportedInstallHint")
            : t("notifications.unsupported"),
        );
        return;
      }
      if (blocked && !enabled) {
        toast.error(t("notifications.blocked"));
        return;
      }
      let outcome;
      try {
        outcome = await toggle();
      } catch {
        toast.error(t("notifications.setupFailed"));
        return;
      }
      if (outcome.state === "on") {
        if (outcome.ok) toast.success(t("notifications.enabled"));
        else toast.error(t("notifications.setupFailed"));
      } else if (outcome.state === "off") {
        if (outcome.ok) toast.success(t("notifications.disabled"));
        else if (outcome.reason === "disablePartial")
          toast.error(t("notifications.disablePartial"));
        else if (outcome.reason === "permissionDismissed")
          toast.message(t("notifications.disabled"));
        else toast.error(t("notifications.setupFailed"));
      } else if (outcome.state === "blocked") {
        toast.error(t("notifications.blocked"));
      } else if (outcome.state === "expired") {
        toast.error(t("notifications.expired"));
      } else {
        toast.error(
          unsupportedMessageKey() === "unsupportedInstallHint"
            ? t("notifications.unsupportedInstallHint")
            : t("notifications.unsupported"),
        );
      }
    },
    [busy, loading, pending, unsupported, blocked, enabled, toggle, t],
  );

  const button = (
    <button
      type="button"
      onClick={(event) => {
        void handleClick(event);
      }}
      disabled={busy || loading || pending}
      aria-label={label}
      aria-pressed={enabled}
      data-testid="reminder-toggle"
      data-state={state}
      className={cn(
        HEADER_ICON_BUTTON,
        enabled && "bg-primary/15 text-primary hover:text-primary",
        pending && "animate-pulse opacity-80",
        expired && "border-amber-500/50 text-amber-400",
        blocked && "opacity-60",
        unsupported && "cursor-not-allowed opacity-40",
        className,
      )}
    >
      {enabled ? (
        <Bell aria-hidden="true" className={HEADER_ICON} />
      ) : (
        <BellOff aria-hidden="true" className={HEADER_ICON} />
      )}
    </button>
  );

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      {statusKey ? (
        <span className="sr-only" role="status">
          {t(`notifications.${statusKey}`)}
        </span>
      ) : null}
    </>
  );
}
