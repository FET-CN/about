// /~username.asc: the member's OpenPGP public key, ASCII-armored. `curl -sL …/~username.asc | gpg --import`.
import type { APIRoute, GetStaticPaths } from "astro";
import { members } from "../lib/site";

export const getStaticPaths = (() =>
  members.filter((member) => member.pgp).map((member) => ({ params: { member: member.slug }, props: { key: member.pgp!.armored } }))) satisfies GetStaticPaths;

export const GET: APIRoute = ({ props }) => new Response(props.key, { headers: { "Content-Type": "application/pgp-keys; charset=utf-8" } });
