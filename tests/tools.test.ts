import { expect, test } from "bun:test";
import { runTool } from "../src/tools";

test("weather is deterministic and requires a city", () => {
  expect(runTool("get_weather", { city: " Mumbai " })).toEqual({
    city: "Mumbai", temperature_c: 27, conditions: "Partly cloudy",
  });
  expect(runTool("get_weather", { city: " " })).toHaveProperty("error");
});

test("spoken order numbers, missing orders and unknown tools", () => {
  expect(runTool("get_order_status", { order_id: "#1 2 3 4" })).toHaveProperty("eta", "Today by 6 PM");
  expect(runTool("get_order_status", { order_id: 5678 })).toHaveProperty("status", "Processing");
  expect(runTool("get_order_status", { order_id: "9999" })).toHaveProperty("error");
  expect(runTool("delete_order", {})).toHaveProperty("error");
});
