import { GOVERNANCE_ERROR_MESSAGES, GovernanceError, contractErrorCode, parseGovernanceError } from "@quorum/sdk";
import { t } from "./i18n";

/**
 * Maps a contract error or wallet rejection to a human-readable message.
 * Tries governance error codes first, then wallet rejections, then falls back to the error message.
 */
export function describeError(error: unknown): string {
  // Check for governance error codes first
  const govError = parseGovernanceError(error);
  if (govError !== undefined) {
    const code = govError as GovernanceError;
    const baseMessage = GOVERNANCE_ERROR_MESSAGES[code];
    return baseMessage || t("errors.unknown");
  }

  // Check for wallet rejections (Freighter/Albedo patterns)
  const errorMessage = error instanceof Error ? error.message : String(error);
  if (errorMessage.includes("User rejected") || errorMessage.includes("user cancelled")) {
    return t("errors.walletRejected");
  }

  // Fall back to the error message itself
  if (errorMessage && errorMessage.length > 0) {
    return errorMessage;
  }

  return t("errors.unknown");
}
