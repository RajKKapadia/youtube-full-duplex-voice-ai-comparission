import { expect, test } from "bun:test";
import { runTool } from "../src/tools";
import { weatherCity } from "../src/weather-demo";

test("weather demo matches current city questions and skips unrelated speech", () => {
  expect(weatherCity("What's the weather in Mumbai?")).toBe("Mumbai");
  expect(weatherCity("Instead please check the weather in New Delhi right now.")).toBe("New Delhi");
  expect(weatherCity("What’s the temperature in São Paulo today?")).toBe("São Paulo");
  for (const text of ["Why is the sky blue?", "What is the weather?", "Weather in Mumbai tomorrow?",
    "What is the weather like in my city?", "Don't check the weather in Mumbai.", "Where is order 1234?"]) {
    expect(weatherCity(text)).toBeUndefined();
  }
});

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
