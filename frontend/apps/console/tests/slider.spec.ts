import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";

const origin = process.env.MERIDIAN_E2E_ORIGIN;
const file = process.env.MERIDIAN_E2E_PASSWORD_FILE;
const enabled = process.env.MERIDIAN_E2E_SLIDER;
test.skip(
  process.env.MERIDIAN_DEPLOYMENT !== "local-test" ||
    origin !== "http://meridian.localhost:18608" ||
    !file ||
    !enabled,
);

test("login policy, password visibility and single-use proof", async ({
  page,
  request,
}) => {
  const md5 = (text: string) => createHash("md5").update(text).digest("hex");
  const password = readFileSync(file!, "utf8").trim();
  const login = "developer";
  const credentials = { login, password: { stackloom: md5(md5(password)) } };
  const post = (path: string, data: unknown) =>
    request.post(origin + "/apiv1/auth/" + path, {
      headers: { Origin: origin! },
      data,
    });
  const submit = page.getByRole("button", { name: "登录", exact: true });
  const account = page.getByLabel("账号");
  const input = page.getByLabel("密码", { exact: true });
  const thumb = page.getByRole("slider");
  let sliders = 0;
  page.on("request", (req) => {
    if (req.url().endsWith("/auth/slider")) sliders++;
  });
  const settings = await (await post("providers", {})).json();
  expect(settings).not.toHaveProperty("legacy");
  await page.goto(origin!);
  await account.fill(login);
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(input).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "显示密码" }).click();
  await expect(input).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "隐藏密码" }).click();
  await expect(input).toHaveAttribute("type", "password");
  await input.fill(password);
  if (enabled === "true") {
    await expect(submit).toBeDisabled();
    await expect(thumb).toBeVisible();
    for (const path of ["signin", "start"]) {
      for (const data of [
        credentials,
        { ...credentials, proof: randomBytes(32).toString("hex") },
      ]) {
        const res = await post(path, data);
        expect(res.status()).toBe(422);
        expect((await res.json()).error_key).toMatch(/slider_invalid$/);
      }
    }
    const { challenge } = await (await post("slider", { login })).json();
    expect(
      (
        await post("slider", { login, challenge, positions: [0, 100] })
      ).status(),
    ).toBe(422);
    expect(
      (
        await post("slider", { login, challenge, positions: [0, 45, 100] })
      ).status(),
    ).toBe(422);
    const drag = async (portion: number) => {
      const box = (await thumb.boundingBox())!;
      const track = (await page.locator('[data-slot="slider"]').boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(
        track.x + track.width * portion,
        box.y + box.height / 2,
        { steps: 18 },
      );
      await page.mouse.up();
    };
    await drag(0.55);
    await expect(submit).toBeDisabled();
    await expect(thumb).toHaveAttribute("aria-valuenow", "0");
    await drag(1);
    await expect(submit).toBeEnabled();
    await account.fill("observer");
    await expect(submit).toBeDisabled();
    await account.fill(login);
    await thumb.press("ArrowRight");
    await thumb.press("End");
    await expect(submit).toBeEnabled();
    await input.fill(randomBytes(20).toString("hex"));
    await submit.click();
    await expect(page.getByRole("alert")).toContainText("账号或密码");
    await expect(submit).toBeDisabled();
    await input.fill(password);
    await drag(1);
  } else {
    await expect(submit).toBeEnabled();
    await expect(thumb).toHaveCount(0);
    expect((await post("slider", { login })).status()).toBe(403);
  }
  const sent = page.waitForRequest("**/apiv1/auth/signin");
  await submit.click();
  const body = (await sent).postDataJSON();
  expect(body.password?.stackloom === credentials.password.stackloom).toBe(
    true,
  );
  expect(JSON.stringify(body).includes(password)).toBe(false);
  await expect(page.getByRole("heading", { name: "工作台" })).toBeVisible();
  if (enabled === "true") {
    expect((await post("signin", body)).status()).toBe(422);
    const { challenge } = await (await post("slider", { login })).json();
    const { proof } = await (
      await post("slider", { login, challenge, positions: [0, 54, 100] })
    ).json();
    expect(
      (
        await post("signin", { ...credentials, login: "observer", proof })
      ).status(),
    ).toBe(422);
    const concurrent = await Promise.all(
      [1, 2].map(() => post("signin", { ...credentials, proof })),
    );
    expect(concurrent.map((r) => r.status()).sort()).toEqual([200, 422]);
  } else {
    expect(sliders).toBe(0);
    expect(body.proof).toBeUndefined();
  }
});
