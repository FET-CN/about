// /~username.keys: the member's SSH public keys, one authorized_keys line each (like github.com/<login>.keys).
import type { APIRoute, GetStaticPaths } from "astro";
import { members } from "../lib/site";

export const getStaticPaths = (() =>
  members
    .filter((member) => member.ssh.length)
    .map((member) => ({ params: { member: member.slug }, props: { keys: member.ssh.map((key) => key.line).join("\n") + "\n" } }))) satisfies GetStaticPaths;

export const GET: APIRoute = ({ props }) => new Response(props.keys, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
