import {
  definePluginApp,
  experimental_showErrorToast,
  experimental_useRpcMutation,
  experimental_useRpcQuery,
} from "@get-bb/plugin-sdk/app";
import { createElement as h } from "react";
import { callSettings } from "./lib/call-settings.ts";

const ru = globalThis.navigator?.language?.startsWith("ru");
const title = ru ? "Вызовы Dot" : "Dot calls";

function CallSwitch() {
  const query = experimental_useRpcQuery({
    contract: callSettings,
    method: "getCalls",
    input: null,
  });
  const write = experimental_useRpcMutation({
    contract: callSettings,
    method: "setCalls",
    optimistic(input, cache) {
      cache.update("getCalls", null, () => input);
    },
  });
  const active = query.data;
  if (active == null)
    return query.error
      ? h("button", { onClick: query.refetch }, ru ? "Повторить" : "Retry")
      : h("span", { "aria-busy": true }, title + "…");
  return h(
    "button",
    {
      type: "button",
      role: "switch",
      "aria-label": title,
      "aria-checked": active,
      disabled: write.isPending,
      onClick: () =>
        void write.mutate(!active).catch((error) =>
          experimental_showErrorToast({
            error,
            fallbackMessage: ru
              ? "Не удалось изменить настройку вызовов"
              : "Could not update Dot calls",
          }),
        ),
      style: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        width: "100%",
        padding: "9px 10px",
        color: "inherit",
        background: "transparent",
        border: 0,
        borderRadius: 8,
        textAlign: "left",
        cursor: "pointer",
        font: "inherit",
      },
    },
    h(
      "span",
      null,
      h("strong", { style: { fontWeight: 550 } }, title),
      h(
        "span",
        {
          style: { display: "block", opacity: 0.7, fontSize: 12, marginTop: 2 },
        },
        active
          ? ru
            ? "При новом ответе"
            : "On new replies"
          : ru
            ? "Выключены"
            : "Off",
      ),
    ),
    h(
      "span",
      {
        "aria-hidden": true,
        style: {
          display: "flex",
          alignItems: "center",
          flexShrink: 0,
          width: 36,
          height: 21,
          padding: 3,
          boxSizing: "border-box",
          borderRadius: 20,
          background: active ? "#12976c" : "#858993",
        },
      },
      h("span", {
        style: {
          width: 15,
          height: 15,
          borderRadius: "50%",
          background: "white",
          transform: active ? "translateX(15px)" : "none",
          transition: "transform 140ms",
        },
      }),
    ),
  );
}

export default definePluginApp((app) => {
  app.experimental_sidebarFooter.register({
    kind: "disclosure",
    id: "dot-calls",
    icon: "Phone",
    label: title,
    component: CallSwitch,
  });
});
