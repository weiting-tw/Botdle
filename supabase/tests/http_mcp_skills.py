"""Skills over HTTP against a local Supabase stack: a bot reads the same text with the
tools and with the MCP extension io.modelcontextprotocol/skills, through the served
`mcp` function, and a revoked bot reads nothing.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable or anon key> \\
        python3 supabase/tests/http_mcp_skills.py

Leaves a throwaway user in the scratch database. Never point it at the hosted
project. Standard library only.
"""
import hashlib
import os
import sys
import time

from http_connect_and_revoke import API, BASE, KEY, MCP, call, check, exchange, results

SKILLS = "io.modelcontextprotocol/skills"


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    email = f"skills-{int(time.time())}-{os.getpid()}@example.test"
    owner = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "skills-" + os.urandom(6).hex()},
                 headers={"apikey": KEY})[1]["access_token"]
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]
    general = call("GET", f"{BASE}/rest/v1/channels?workspace_id=eq.{ws}&name=eq.general&select=id", None, owner, {"apikey": KEY})[1][0]["id"]
    code = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": "skills", "channel_ids": [general]}, owner)[1]
    token = exchange(code["connect_code"])[1]["token"]

    def rpc(method, params=None):
        st, r = call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}, token)
        return st, r if st != 200 else r.get("result", r)

    def modern(method, params=None, name=None):
        headers = {"MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method, **({"Mcp-Name": name} if name else {})}
        meta = {"io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}}
        st, r = call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": method, "params": {**(params or {}), "_meta": meta}}, token, headers)
        return st, r.get("result", r)

    def tool(name, args=None):
        return rpc("tools/call", {"name": name, "arguments": args or {}})[1]

    for label, (st, r) in (("initialize", rpc("initialize", {"protocolVersion": "2025-06-18"})), ("server/discover", modern("server/discover"))):
        caps = r.get("capabilities", {})
        check(f"{label} declares skills and resources", st == 200 and SKILLS in caps.get("extensions", {}) and "resources" in caps, (st, r))

    listed = tool("list_skills")["structuredContent"]["skills"]
    check("list_skills has some", len(listed) > 0, listed)
    entries = rpc("skills/list")[1].get("skills", [])
    check("skills/list has the same ones", [(e["frontmatter"]["name"], e["resources"][0]["digest"]) for e in entries]
          == [(s["name"], s["digest"]) for s in listed], entries)
    check("2026-07-28: so does it there", modern("skills/list")[1].get("skills") == entries)
    for e in entries:
        name, uri, file = e["frontmatter"]["name"], e["uri"], e["resources"][0]
        text = tool("get_skill", {"name": name})["structuredContent"]["text"]
        raw = text.encode()
        check(f"{name}: the text matches its digest and size",
              file["digest"] == "sha256:" + hashlib.sha256(raw).hexdigest() and file["size"] == len(raw), file)
        check(f"{name}: resources/read gives the same text", rpc("resources/read", {"uri": uri})[1]["contents"][0]["text"] == text
              and modern("resources/read", {"uri": uri}, uri)[1]["contents"][0]["text"] == text)

    unknown = "skill://nope/SKILL.md"
    for method in ("skills/get", "resources/read"):
        r = rpc(method, {"uri": unknown})[1]
        check(f"{method}: unknown is -32602", r.get("error", {}).get("code") == -32602, r)
    check("get_skill: unknown is an error of the tool", tool("get_skill", {"name": "nope"}).get("isError") is True)

    conn = call("POST", API + "/v1/register", {}, token)[1]["connector"]["id"]
    call("POST", f"{API}/owner/connectors/{conn}/revoke", {"reason": "skills check"}, owner)
    for method, params in (("skills/list", {}), ("resources/read", {"uri": entries[0]["uri"]}), ("tools/call", {"name": "list_skills", "arguments": {}})):
        check(f"revoked: {method} is 401", rpc(method, params)[0] == 401)

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
