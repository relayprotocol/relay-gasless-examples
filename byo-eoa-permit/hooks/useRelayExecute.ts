"use client";

import { useState, useCallback } from "react";
import { useWalletClient, usePublicClient, useSwitchChain } from "wagmi";
import type { Hex, WalletClient } from "viem";
import { postSignature, pollStatus } from "@/lib/relay";
import type {
  RelayQuoteResponse,
  RelayStatusResponse,
  Step,
  ProgressStep,
  ExecutionState,
} from "@/lib/types";

const INITIAL_STATE: ExecutionState = {
  status: "idle",
  steps: [],
  error: null,
  fillStatus: null,
};

// ── Signing helpers ──

async function signStep(
  walletClient: WalletClient,
  step: Step
): Promise<Hex> {
  const signData = step.data.sign;
  if (!signData) throw new Error("Step has no sign data");

  if (signData.signatureKind === "eip191") {
    const message = signData.message!;
    // If message is a 32-byte hex hash, sign as raw bytes
    if (/^0x[0-9a-fA-F]{64}$/.test(message)) {
      return walletClient.signMessage({
        account: walletClient.account!,
        message: { raw: message as Hex },
      });
    }
    return walletClient.signMessage({
      account: walletClient.account!,
      message,
    });
  }

  // EIP-712 — strip EIP712Domain from types if present (viem constructs it from domain)
  const { EIP712Domain: _, ...types } = signData.types ?? {};

  return walletClient.signTypedData({
    account: walletClient.account!,
    domain: signData.domain as any,
    types,
    primaryType: signData.primaryType!,
    message: signData.value as any,
  });
}

// ── Main hook ──

export function useRelayExecute() {
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient();
  const { switchChainAsync } = useSwitchChain();

  const [state, setState] = useState<ExecutionState>(INITIAL_STATE);

  const updateStepStatus = useCallback(
    (idx: number, status: ProgressStep["status"]) => {
      setState((prev) => {
        const steps = prev.steps.map((s, i) =>
          i === idx ? { ...s, status } : s
        );
        return { ...prev, steps };
      });
    },
    []
  );

  const execute = useCallback(
    async (quote: RelayQuoteResponse) => {
      if (!walletClient) throw new Error("Wallet not connected");

      // Build progress steps from the quote
      const toProgressStep = (step: Step): ProgressStep => ({
        id: step.id,
        label: step.action,
        description: step.description,
        status: "pending",
      });
      const progressSteps: ProgressStep[] = quote.steps.map(toProgressStep);
      progressSteps.push({
        id: "fill",
        label: "Waiting for Fill",
        description: "Relay is filling your order on the destination chain",
        status: "pending",
      });

      setState({
        status: "executing",
        steps: progressSteps,
        error: null,
        fillStatus: null,
      });

      const requestId = quote.requestId;
      const steps = [...quote.steps];

      try {
        for (let si = 0; si < steps.length; si++) {
          const step = steps[si];
          if (step.status === "complete") {
            updateStepStatus(si, "complete");
            continue;
          }
          updateStepStatus(si, "active");

          if (step.kind === "signature") {
            // Sign the data
            const signature = await signStep(walletClient, step);

            // Post to Relay. A permit can return a transaction step for the
            // wallet to send next (e.g. a same-chain permit swap).
            if (step.data.post) {
              const result = await postSignature(
                step.data.post.endpoint,
                signature,
                step.data.post.body
              );
              if (result.steps?.length) {
                const next = result.steps;
                steps.splice(si + 1, 0, ...next);
                setState((prev) => ({
                  ...prev,
                  steps: [
                    ...prev.steps.slice(0, si + 1),
                    ...next.map(toProgressStep),
                    ...prev.steps.slice(si + 1),
                  ],
                }));
              }
            }
          } else if (step.kind === "transaction") {
            // Switch chain if needed
            const txChainId = step.data.chainId;
            if (txChainId) {
              await switchChainAsync({ chainId: txChainId });
            }

            const hash = await walletClient.sendTransaction({
              account: walletClient.account!,
              to: step.data.to as Hex,
              data: (step.data.data as Hex) ?? "0x",
              value: step.data.value ? BigInt(step.data.value) : 0n,
              gas: step.data.gas ? BigInt(step.data.gas) : undefined,
            });

            // Wait for receipt
            if (publicClient) {
              const receipt = await publicClient.waitForTransactionReceipt({ hash });
              if (receipt.status !== "success") {
                throw new Error(`Step ${step.id} reverted`);
              }
            }
          }

          updateStepStatus(si, "complete");
        }

        // Poll for fill
        const fillIdx = steps.length;
        setState((prev) => ({
          ...prev,
          steps: prev.steps.map((s, i) =>
            i === fillIdx ? { ...s, status: "active" } : s
          ),
        }));

        if (requestId) {
          const finalStatus = await pollStatus(
            requestId,
            (status: RelayStatusResponse) => {
              setState((prev) => ({ ...prev, fillStatus: status }));
            }
          );

          if (finalStatus.status === "success") {
            setState((prev) => ({
              ...prev,
              status: "complete",
              steps: prev.steps.map((s, i) =>
                i === fillIdx ? { ...s, status: "complete" } : s
              ),
            }));
          } else {
            setState((prev) => ({
              ...prev,
              status: "error",
              error: `Fill ${finalStatus.status}${finalStatus.details ? `: ${finalStatus.details}` : ""}`,
              steps: prev.steps.map((s, i) =>
                i === fillIdx ? { ...s, status: "error" } : s
              ),
            }));
          }
        } else {
          // No requestId to poll — mark as complete optimistically
          setState((prev) => ({
            ...prev,
            status: "complete",
            steps: prev.steps.map((s, i) =>
              i === fillIdx ? { ...s, status: "complete" } : s
            ),
          }));
        }
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Unknown error occurred";

        setState((prev) => {
          const activeIdx = prev.steps.findIndex(
            (s) => s.status === "active"
          );
          return {
            ...prev,
            status: "error",
            error: message,
            steps: prev.steps.map((s, i) =>
              i === activeIdx ? { ...s, status: "error" } : s
            ),
          };
        });
      }
    },
    [walletClient, publicClient, switchChainAsync, updateStepStatus]
  );

  const reset = useCallback(() => setState(INITIAL_STATE), []);

  return { executionState: state, execute, reset };
}
