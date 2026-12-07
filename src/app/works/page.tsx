import { redirect } from "next/navigation";

/** 展示一覧はトップページに移った。以前のアドレスで開いても一覧へ送る */
export default function WorksPage() {
  redirect("/");
}
