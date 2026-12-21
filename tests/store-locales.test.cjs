const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "../extension");
for (const lang of ["tr", "en"]) {
  test("Manifest, popup ve hata mesajları · " + lang, () => {
    const catalog = require(path.join(root, "_locales", lang, "messages.json"));
    const getMessage = (key, values = []) => {
      assert.ok(catalog[key], key);
      return catalog[key].message.replace(/\$(\w+)\$/g, (_, name) => {
        const position = Number(catalog[key].placeholders[name].content.slice(1));
        return values[position - 1];
      });
    };
    const manifest = require(path.join(root,"manifest.json"));
    for (const ref of [manifest.name,manifest.description,manifest.action.default_title]) {
      assert.ok(getMessage(ref.match(/^__MSG_(.+)__$/)[1]));
    }
    const popup = fs.readFileSync(path.join(root,"popup.js"),"utf8");
    for (const match of popup.matchAll(/\bmsg\("([^"]+)"/g)) assert.ok(catalog[match[1]]);
    const background = fs.readFileSync(path.join(root,"background.js"),"utf8");
    const localize = vm.runInNewContext(background.split("function unsupported")[0]+"\nuserMessage",
      {chrome:{i18n:{getMessage}}});
    assert.equal(localize("3 deneme başarısız. Boş yanıt"),getMessage("attempts")+getMessage("emptyResponse"));
    assert.equal(getMessage("progressCount",["2","5","40"]),lang === "en" ? "2/5 segments · 40%" : "2/5 parça · %40");
  });
}
