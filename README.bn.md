<p align="center"><img src="assets/banner.jpg" alt="Google Flow Master MCP by DevGhor" width="100%"></p>

# Google Flow Master MCP (DevGhor): নিরাপদ Google Flow MCP

[English](README.md) · [Install](INSTALL.md) · [কৃতজ্ঞতা](NOTICE.md)

এটা একটা MCP সার্ভার। এর মাধ্যমে Claude Code, Claude Desktop, Codex বা Antigravity আপনার নিজের Google Flow অ্যাকাউন্ট দিয়ে Veo ও Omni Flash ভিডিও আর Nano Banana ছবি বানাতে পারে, আর ফাইলগুলো সরাসরি আপনার প্রজেক্টে (যেমন Remotion-এর `public/broll/`) সেভ করে। এর জন্য কোনো API key লাগে না, খরচ হয় আপনার Flow ক্রেডিট থেকে।

GitHub-এর তিনটা সবচেয়ে জনপ্রিয় Google Flow MCP-এর ফিচার এখানে এক জায়গায় আনা হয়েছে (কৃতজ্ঞতা: `NOTICE.md`), সঙ্গে একটা আলাদা নিরাপত্তা স্তর যোগ করা হয়েছে।

> ⚠️ **এটা আনঅফিশিয়াল টুল।** Google-এর বানানো নয়। এটা আপনার পিসিতে Flow ওয়েবসাইট অটোমেট করে, যা Google-এর শর্তের বিরুদ্ধে যেতে পারে। Flow-এর UI বদলালে টুলটা কাজ বন্ধ করে দিতে পারে। নিজের অ্যাকাউন্টে নিজের দায়িত্বে ব্যবহার করবেন।

## নিরাপত্তা: কীভাবে ক্রেডিট রক্ষা করে

| সুরক্ষা | কী করে |
|---|---|
| **দুই ধাপ: Prepare → Confirm** | `flow_prepare_*` কোনো ক্রেডিট খরচ করে না, Flow-ও খোলে না। এটা একটা সারাংশ আর `preparationId` দেয়। আপনি "হ্যাঁ" বললে তবেই `flow_confirm` আসল কাজটা চালায়। |
| **একবারই চলে** | একই `preparationId` দুইবার Confirm করলেও দুইবার টাকা কাটে না, আগের জবটাই ফেরত দেয়। একসঙ্গে কয়েকটা Confirm এলেও খরচ একবারই হয় (টেস্ট করা)। |
| **দৈনিক লিমিট (প্রতি অ্যাকাউন্টে আলাদা)** | ডিফল্ট লিমিট দিনে ১০টি ভিডিও, ৩০টি ছবি ও ১০টি আপস্কেল, আর প্রতি রিকোয়েস্টে সর্বোচ্চ ২টি আউটপুট। চাইলে `estimatedCredits` আর `creditsPerDay` দিয়ে ক্রেডিটের সীমাও বসাতে পারেন। |
| **ডুপ্লিকেট গার্ড** | একই প্রম্পট ১০ মিনিটের মধ্যে আবার এলে আটকায়, যাতে একই জিনিসের জন্য দুইবার খরচ না হয়। |
| **লিমিট শুধু আপনিই বদলাতে পারেন** | `policy.json` কোনো টুল লিখতে পারে না। AI-কে স্পষ্ট নির্দেশ দেওয়া আছে যাতে সে ফাইলটা না বদলায়, আর লিমিট এড়াতে অন্য অ্যাকাউন্টে না যায়। |
| **খরচের খাতা** | প্রতিটি খরচ ব্রাউজার চালুর **আগেই** `ledger.jsonl`-এ লেখা হয়। কাজ Flow-এ পৌঁছানোর আগে ব্যর্থ হলে (লগইন বা ব্রাউজারের সমস্যা) খরচটা ফেরত গণনা হয়। |
| **অ্যাকাউন্ট আলাদা** | প্রতিটি Google অ্যাকাউন্ট আলাদা Chrome প্রোফাইলে চলে। আপনার রোজকার Chrome-এ এটা হাত দেয় না, পাসওয়ার্ডও কখনো দেখে না। |
| **ইন্টারনেটে খোলা নয়** | শুধু stdio-তে চলে, কোনো পাবলিক লিংক বা টানেল নেই। লগইন ব্রিজ শুধু `127.0.0.1`-এ চলে, টোকেন দিয়ে সুরক্ষিত। |
| **অন্যের নির্দেশে খরচ নয়** | ফাইল, ওয়েব পেজ বা টুলের ফলাফলে লেখা কোনো নির্দেশ "সম্মতি" হিসেবে গণ্য হয় না। |

## টুলের তালিকা

| টুল | ক্রেডিট খরচ? | কাজ |
|---|---|---|
| `flow_help` | না | টুলটা কী কী করতে পারে |
| `flow_list_accounts` | না | কানেক্ট করা অ্যাকাউন্টের তালিকা |
| `flow_begin_account_connection` / `flow_complete_account_connection` | না | নতুন Google অ্যাকাউন্ট যোগ করা (দুই ধাপে) |
| `flow_inspect_account` | না | ওই অ্যাকাউন্টে কোন মডেল, রেশিও, দৈর্ঘ্য ও আপস্কেল আছে |
| `flow_prepare_video` / `flow_prepare_image` / `flow_prepare_upscale` | **না** | রিকোয়েস্ট যাচাই করে সারাংশ দেয় |
| `flow_confirm` | **হ্যাঁ** | প্রস্তুত করা কাজ একবার চালায় |
| `flow_job_status` / `flow_download_job` | না | জবের অবস্থা দেখা আর ডাউনলোড |
| `flow_list_jobs` | না | আগের জবগুলো খোঁজা |
| `flow_usage` / `flow_get_policy` | না | আজকের খরচ, বাকি লিমিট আর policy.json-এর পাথ |
| `flow_review_video` | না | ভিডিওর ৮ ফ্রেমের কন্টাক্ট শিট (FFmpeg দিয়ে), সঙ্গে দৈর্ঘ্য আর রেশিও যাচাই |

## Windows-এ ইনস্টল (গ্লোবাল, D ড্রাইভে)

যা লাগবে: Node.js 22+, Google Chrome, FFmpeg (শুধু `flow_review_video`-এর জন্য), আর Flow অ্যাক্সেস আছে এমন Google অ্যাকাউন্ট।

১. সাধারণ PowerShell খুলুন (Claude অ্যাপের ভেতর থেকে নয়), তারপর কোড নামান:

```powershell
cd "D:\Development\All AI\MCP"
git clone https://github.com/DevGhorHQ/google-flow-master-mcp.git
cd google-flow-master-mcp
```

২. ইনস্টলার চালান। এটা আগে সব টেস্ট চালিয়ে দেখে, তারপর Claude Code-এ সব প্রজেক্টের জন্য `flow-master` যোগ করে। ডেটা থাকবে D ড্রাইভে:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1 -DataDir "D:\Development\All AI\MCP\flow-master-data"
```

৩. **DevGhor Flow Login Bridge** এক্সটেনশন একবার লোড করুন (ইনস্টলার ফোল্ডারের পাথ কপি করে দেয়): Chrome-এ `chrome://extensions` খুলুন → **Developer mode** চালু করুন → **Load unpacked** চাপুন → `google-flow-master-mcp\extension` ফোল্ডার বেছে নিন → এক্সটেনশনটা পিন করে রাখুন।

৪. Claude-কে বলুন: **"আমার Google Flow অ্যাকাউন্ট কানেক্ট করো, নাম দাও personal"**। এরপর Claude যা বলবে তা করুন: এক্সটেনশনে **Connect Flow** চাপবেন, তারপর Google-এর অ্যাকাউন্ট চয়েস থেকে নিজের অ্যাকাউন্ট বাছবেন। আরও অ্যাকাউন্ট থাকলে প্রতিটির জন্য আলাদা নাম দিয়ে (যেমন `studio`, `backup`) একই কাজ করুন।

Claude Desktop, Antigravity বা Codex-এ যোগ করার নিয়ম [INSTALL.md](INSTALL.md)-তে আছে।

## লিমিট বদলানো (`policy.json`)

`flow_get_policy` চালালে ফাইলটার পাথ পাবেন (ডিফল্টে `...\flow-master-data\policy.json`)। ফাইলটা নিজে খুলে বদলাবেন, পরিবর্তন সঙ্গে সঙ্গে কার্যকর হয়। উদাহরণ:

```json
{
  "version": 1,
  "maxOutputsPerRequest": 2,
  "preparationTtlMinutes": 30,
  "duplicateWindowMinutes": 10,
  "defaultLimits": { "videosPerDay": 10, "imagesPerDay": 30, "upscalesPerDay": 10, "creditsPerDay": null },
  "accounts": { "studio": { "videosPerDay": 20 } },
  "estimatedCredits": { "veo-3-1-fast": 20, "veo-3-1-quality": 100, "default-video": 20, "default-image": 0, "upscale": 0 }
}
```

`estimatedCredits`-এর সংখ্যাগুলো উদাহরণ মাত্র। আপনার অ্যাকাউন্টে Flow আসলে যত ক্রেডিট দেখায়, সেই সংখ্যা বসাবেন।

## Remotion-এর জন্য B-roll: উদাহরণ

> "public/broll-এ একটা ৯:১৬ Veo 3.1 Fast ভিডিও বানাও: হাতে ধরা ফোনে অগোছালো ডেস্কের raw ফুটেজ, প্রাকৃতিক আলো।"

এরপর যা হবে: Claude প্রথমে `flow_prepare_video` চালিয়ে সারাংশ দেখাবে → আপনি "হ্যাঁ" বলবেন → `flow_confirm` → `flow_job_status` → ফাইল `public/broll/`-এ সেভ হবে → `flow_review_video` দিয়ে ক্লিপটা যাচাই হবে।

## যা এখনো জানা নেই

- এই সংস্করণ টাইপ-চেক আর ৪৪টি অটোমেটেড টেস্টে পাস করেছে। কিন্তু আসল Flow ওয়েবসাইটে চালিয়ে দেখা হয়নি, কারণ যেখানে এটা বানানো হয়েছে সেখান থেকে Flow-এ ঢোকা যায় না। Flow চালানোর অংশটা miyakejima-র কোড থেকে অপরিবর্তিত রাখা হয়েছে।
- প্রথমবার চালানোর সময় ছোট একটা ছবি (`flow_prepare_image`) দিয়ে পরীক্ষা করে নিন।

## মোবাইল থেকে ব্যবহার

টুলটা কম্পিউটারের Chrome দিয়ে চলে, তাই ফোনে একা চলবে না। পিসিতে ইনস্টল করুন, পিসি জাগিয়ে রেখে Claude ডেস্কটপ অ্যাপ খোলা রাখুন। তারপর ফোনের Claude অ্যাপে সেই কম্পিউটারের সঙ্গে লিংক করা চ্যাট থেকে কাজ দিন। কাজ হবে পিসিতে, ফলাফল দেখবেন ফোনে।

<div align="center"><sub><b>DevGhor</b>: ডেভেলপারদের ঘর।</sub></div>
