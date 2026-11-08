import { Suspense } from "react";
import { TopicsPage } from "../studio/Pages";
export default function Page() { return <Suspense fallback={<div>正在读取选题…</div>}><TopicsPage/></Suspense>; }
