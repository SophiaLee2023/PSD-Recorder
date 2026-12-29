// Usage: Encoder.exe <frames.tlr> <output.mp4> [fps]
// Turns a recording into an H.264 MP4 with Windows Media Foundation. C# 5, because it is built with the
// compiler that is part of Windows.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;

static class Program
{
    const double HoldSeconds = 2;   // keep the finished picture on screen at the end

    static int Main(string[] args)
    {
        if (args.Length < 2)
        {
            Console.Error.WriteLine("Usage: Encoder <frames.tlr> <output.mp4> [fps]");
            return 2;
        }
        string partial = args[1] + ".partial.mp4";
        try
        {
            Process.GetCurrentProcess().PriorityClass = ProcessPriorityClass.BelowNormal;
            int fps = args.Length > 2 ? Math.Max(1, (int)double.Parse(args[2],
                System.Globalization.CultureInfo.InvariantCulture)) : 30;
            Encode(args[0], partial, fps);
            File.Delete(args[1]);
            File.Move(partial, args[1]);
            return 0;
        }
        catch (Exception e)
        {
            try { File.Delete(partial); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            Console.Error.WriteLine(e.Message);
            return 1;
        }
    }

    struct Record { public long Offset; public int Length; }

    static List<Record> ReadIndex(Stream s)
    {
        var records = new List<Record>();
        var r = new BinaryReader(s, Encoding.ASCII);
        long size = s.Length, pos = 0;
        while (pos + 16 <= size)
        {
            s.Position = pos;
            if (r.ReadUInt32() != 0x314C5450) break;        // "PTL1"
            uint length = r.ReadUInt32();
            if (pos + 16 + length > size) break;            // still being written
            records.Add(new Record { Offset = pos + 16, Length = (int)length });
            pos += 16 + length;
        }
        return records;
    }

    static byte[] ReadJpeg(Stream s, Record r)
    {
        s.Position = r.Offset;
        byte[] data = new BinaryReader(s, Encoding.ASCII).ReadBytes(r.Length);
        if (data.Length < r.Length) throw new EndOfStreamException();
        return data;
    }

    static void Encode(string input, string output, int fps)
    {
        // Photoshop may keep appending while we read.
        using (var s = new FileStream(input, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        {
            List<Record> index = ReadIndex(s);
            if (index.Count == 0) throw new InvalidDataException("The recording has no frames.");

            // The finished picture decides the video size; earlier crops are fitted into it.
            // H.264 needs even dimensions.
            Size final = LastSize(s, index);
            int width = Math.Max(64, final.Width & ~1), height = Math.Max(64, final.Height & ~1);

            using (var writer = new Mp4Writer(output, width, height, fps))
            {
                // One batch is decoded in parallel while the previous one is being written.
                int size = Math.Max(2, Math.Min(Environment.ProcessorCount / 2, 8));
                var ready = new Batch(size, width, height);
                var next = new Batch(size, width, height);
                ready.Load(s, index, 0);
                byte[] frame = null;
                for (int i = 0; i < index.Count; i += size)
                {
                    int following = i + size;
                    Task loading = Task.Run(() => next.Load(s, index, following));
                    try
                    {
                        // An undecodable frame is skipped rather than failing the whole export.
                        for (int k = 0; k < ready.Count; k++)
                            if (ready.Valid[k]) writer.Write(frame = ready.Frames[k]);
                    }
                    finally { loading.GetAwaiter().GetResult(); }   // unlike Wait(), keeps the original error
                    Batch swap = ready; ready = next; next = swap;
                }
                for (int k = 0; k < fps * HoldSeconds; k++) writer.Write(frame);
                writer.Finish();
            }
        }
    }

    // The size of the last frame that isn't corrupt.
    static Size LastSize(Stream s, List<Record> index)
    {
        for (int i = index.Count - 1; i >= 0; i--)
        {
            try
            {
                using (var ms = new MemoryStream(ReadJpeg(s, index[i])))
                using (var image = new Bitmap(ms)) return image.Size;
            }
            catch (ArgumentException) { }
        }
        throw new InvalidDataException("No frame could be decoded.");
    }

    // Reuses its NV12 buffers; a frame's buffer is only touched once its JPEG decoded successfully.
    sealed class Batch
    {
        public readonly byte[][] Frames;
        public readonly bool[] Valid;
        public int Count;
        readonly int width, height;

        public Batch(int size, int width, int height)
        {
            this.width = width;
            this.height = height;
            Valid = new bool[size];
            Frames = new byte[size][];
            for (int i = 0; i < size; i++) Frames[i] = new byte[width * height * 3 / 2];
        }

        public void Load(Stream s, List<Record> index, int start)
        {
            Count = Math.Max(0, Math.Min(Frames.Length, index.Count - start));
            var jpegs = new byte[Count][];
            for (int k = 0; k < Count; k++) jpegs[k] = ReadJpeg(s, index[start + k]);
            Parallel.For(0, Count, k => { Valid[k] = Decode(jpegs[k], Frames[k], width, height); });
        }
    }

    static bool Decode(byte[] jpeg, byte[] nv12, int width, int height)
    {
        try
        {
            using (var ms = new MemoryStream(jpeg))
            using (var image = new Bitmap(ms))
            {
                // The usual case: already the right size, apart from an odd last row or column.
                bool fits = (image.Width & ~1) == width && (image.Height & ~1) == height;
                if (fits && image.PixelFormat == PixelFormat.Format24bppRgb)
                {
                    ToNV12(image, nv12, width, height);
                    return true;
                }
                using (var canvas = new Bitmap(width, height, PixelFormat.Format32bppRgb))
                {
                    using (var g = Graphics.FromImage(canvas))
                    {
                        g.Clear(Color.Black);
                        if (fits)
                            g.DrawImage(image, new Rectangle(0, 0, width, height), 0, 0, width, height, GraphicsUnit.Pixel);
                        else
                            DrawFitted(g, image, width, height);
                    }
                    ToNV12(canvas, nv12, width, height);
                    return true;
                }
            }
        }
        catch (ArgumentException) { return false; }     // GDI+'s way of saying "corrupt image"
        catch (ExternalException) { return false; }
    }

    static void DrawFitted(Graphics g, Image image, int width, int height)
    {
        double scale = Math.Min((double)width / image.Width, (double)height / image.Height);
        int w = Math.Max(1, (int)Math.Round(image.Width * scale));
        int h = Math.Max(1, (int)Math.Round(image.Height * scale));
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
        g.DrawImage(image, new Rectangle((width - w) / 2, (height - h) / 2, w, h));
    }

    // BT.709 limited range. Done here so colours don't depend on which converter Windows picks.
    static unsafe void ToNV12(Bitmap bitmap, byte[] nv12, int width, int height)
    {
        BitmapData data = bitmap.LockBits(new Rectangle(0, 0, width, height), ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
        try
        {
            fixed (byte* dst = nv12)
            {
                byte* luma = dst, chroma = dst + width * height;
                for (int y = 0; y < height; y += 2)
                {
                    byte* a = (byte*)data.Scan0 + (long)y * data.Stride, b = a + data.Stride;
                    byte* la = luma + (long)y * width, lb = la + width;
                    for (int x = 0; x < width; x += 2, a += 8, b += 8, chroma += 2)
                    {
                        la[x] = Luma(a); la[x + 1] = Luma(a + 4);
                        lb[x] = Luma(b); lb[x + 1] = Luma(b + 4);
                        int B = a[0] + a[4] + b[0] + b[4], G = a[1] + a[5] + b[1] + b[5], R = a[2] + a[6] + b[2] + b[6];
                        chroma[0] = (byte)(((-6596 * R - 22189 * G + 28784 * B + (1 << 17)) >> 18) + 128);
                        chroma[1] = (byte)(((28784 * R - 26145 * G - 2639 * B + (1 << 17)) >> 18) + 128);
                    }
                }
            }
        }
        finally { bitmap.UnlockBits(data); }
    }

    static unsafe byte Luma(byte* p)
    {
        return (byte)(((11966 * p[2] + 40254 * p[1] + 4064 * p[0] + (1 << 15)) >> 16) + 16);
    }
}

sealed class Mp4Writer : IDisposable
{
    static readonly Guid MajorType = new Guid("48eba18e-f8c9-4687-bf11-0a74c9f96a8f");
    static readonly Guid Subtype = new Guid("f7e34c9a-42e8-4714-b74b-cb29d72c35e5");
    static readonly Guid AvgBitrate = new Guid("20332624-fb0d-4d9e-bd0d-cbf6786c102e");
    static readonly Guid InterlaceMode = new Guid("e2724bb8-e676-4806-b4b2-a8d6efb44ccd");
    static readonly Guid FrameSize = new Guid("1652c33d-d6b2-4012-b834-72030849a37d");
    static readonly Guid FrameRate = new Guid("c459a2e8-3d2c-4e44-b132-fee5156c7bb0");
    static readonly Guid PixelAspect = new Guid("c6376a1e-8d0a-4027-be45-6d9a0ad39bb6");
    static readonly Guid Profile = new Guid("ad76a80b-2d5c-4e0b-b375-64e520137036");
    static readonly Guid YuvMatrix = new Guid("3e23d450-2c75-4d25-a00e-b91670d12327");
    static readonly Guid Primaries = new Guid("dbfbe4d7-0740-4ee0-8192-850ab0e21935");
    static readonly Guid Transfer = new Guid("5fb0fce9-be5c-4935-a811-ec838f8eed93");
    static readonly Guid NominalRange = new Guid("c21b8ee5-b956-4071-8daf-325edf5cab11");
    static readonly Guid HardwareTransforms = new Guid("a634a91c-822b-41b9-a494-4de4643612b0");
    static readonly Guid Video = new Guid("73646976-0000-0010-8000-00AA00389B71");
    static readonly Guid H264 = new Guid("34363248-0000-0010-8000-00AA00389B71");
    static readonly Guid NV12 = new Guid("3231564E-0000-0010-8000-00AA00389B71");

    readonly IMFSinkWriter writer;
    readonly int fps;
    long frames;

    public Mp4Writer(string path, int width, int height, int fps)
    {
        this.fps = fps;
        MF.MFStartup(0x20070, 0);
        // Prefer the GPU's encoder; it may reject unusual sizes, so fall back to the software one.
        try { writer = Create(path, width, height, true); }
        catch (COMException) { writer = Create(path, width, height, false); }
    }

    IMFSinkWriter Create(string path, int width, int height, bool hardware)
    {
        IMFAttributes options;
        MF.MFCreateAttributes(out options, 1);
        Set(options, HardwareTransforms, hardware ? 1 : 0);
        IMFSinkWriter w;
        MF.MFCreateSinkWriterFromURL(path, IntPtr.Zero, options, out w);
        try
        {
            IMFMediaType output = Type(H264, width, height);
            Set((IMFAttributes)output, AvgBitrate, (int)Math.Min(40e6, Math.Max(1e6, 0.12 * width * height * fps)));
            Set((IMFAttributes)output, Profile, 100);       // High
            int stream;
            w.AddStream(output, out stream);
            w.SetInputMediaType(0, Type(NV12, width, height), null);
            w.BeginWriting();
            return w;
        }
        catch
        {
            Marshal.FinalReleaseComObject(w);
            throw;
        }
    }

    IMFMediaType Type(Guid subtype, int width, int height)
    {
        IMFMediaType type;
        MF.MFCreateMediaType(out type);
        var a = (IMFAttributes)type;
        Set(a, MajorType, Video);
        Set(a, Subtype, subtype);
        Set(a, InterlaceMode, 2);                           // progressive
        Set(a, FrameSize, Pack(width, height));
        Set(a, FrameRate, Pack(fps, 1));
        Set(a, PixelAspect, Pack(1, 1));
        Set(a, YuvMatrix, 1);                               // BT.709
        Set(a, Primaries, 2);                               // BT.709
        Set(a, Transfer, 5);                                // BT.709
        Set(a, NominalRange, 2);                            // 16-235
        return type;
    }

    static long Pack(int high, int low) { return ((long)high << 32) | (uint)low; }
    static void Set(IMFAttributes a, Guid key, int value) { a.SetUINT32(ref key, value); }
    static void Set(IMFAttributes a, Guid key, long value) { a.SetUINT64(ref key, value); }
    static void Set(IMFAttributes a, Guid key, Guid value) { a.SetGUID(ref key, ref value); }

    public void Write(byte[] nv12)
    {
        IMFMediaBuffer buffer;
        IMFSample sample;
        MF.MFCreateMemoryBuffer(nv12.Length, out buffer);
        IntPtr p; int max, current;
        buffer.Lock(out p, out max, out current);
        Marshal.Copy(nv12, 0, p, nv12.Length);
        buffer.Unlock();
        buffer.SetCurrentLength(nv12.Length);
        MF.MFCreateSample(out sample);
        sample.AddBuffer(buffer);
        long start = frames * 10000000 / fps, end = (frames + 1) * 10000000 / fps;
        sample.SetSampleTime(start);
        sample.SetSampleDuration(end - start);
        writer.WriteSample(0, sample);                      // blocks when the encoder falls behind
        frames++;
        Marshal.ReleaseComObject(sample);
        Marshal.ReleaseComObject(buffer);
    }

    public void Finish() { writer.DoFinalize(); }

    public void Dispose()
    {
        Marshal.FinalReleaseComObject(writer);
        MF.MFShutdown();
    }
}

static class MF
{
    [DllImport("mfplat.dll", PreserveSig = false)] public static extern void MFStartup(int version, int flags);
    [DllImport("mfplat.dll", PreserveSig = false)] public static extern void MFShutdown();
    [DllImport("mfplat.dll", PreserveSig = false)] public static extern void MFCreateAttributes(out IMFAttributes a, int size);
    [DllImport("mfplat.dll", PreserveSig = false)] public static extern void MFCreateMediaType(out IMFMediaType t);
    [DllImport("mfplat.dll", PreserveSig = false)] public static extern void MFCreateSample(out IMFSample s);
    [DllImport("mfplat.dll", PreserveSig = false)] public static extern void MFCreateMemoryBuffer(int length, out IMFMediaBuffer b);
    [DllImport("mfreadwrite.dll", PreserveSig = false, CharSet = CharSet.Unicode)]
    public static extern void MFCreateSinkWriterFromURL(string url, IntPtr stream, IMFAttributes a, out IMFSinkWriter w);
}

// COM calls go by slot number, so methods we never call are only placeholders ("_n").

[ComImport, Guid("2cd2d921-c447-44a7-a13c-4adabfc247e3"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMFAttributes
{
    void _1(); void _2(); void _3(); void _4(); void _5(); void _6(); void _7(); void _8(); void _9();
    void _10(); void _11(); void _12(); void _13(); void _14(); void _15(); void _16(); void _17(); void _18();
    void SetUINT32([In] ref Guid key, int value);
    void SetUINT64([In] ref Guid key, long value);
    void _21();
    void SetGUID([In] ref Guid key, [In] ref Guid value);
}

[ComImport, Guid("44ae0fa8-ea31-4109-8d2e-4cae4997c555"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMFMediaType { }

[ComImport, Guid("c40a00f2-b93a-4d80-ae8c-5a1c634f58e4"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMFSample
{
    void _1(); void _2(); void _3(); void _4(); void _5(); void _6(); void _7(); void _8(); void _9(); void _10();
    void _11(); void _12(); void _13(); void _14(); void _15(); void _16(); void _17(); void _18(); void _19(); void _20();
    void _21(); void _22(); void _23(); void _24(); void _25(); void _26(); void _27(); void _28(); void _29(); void _30();
    void GetSampleFlags(); void SetSampleFlags(); void GetSampleTime();
    void SetSampleTime(long time);
    void GetSampleDuration();
    void SetSampleDuration(long duration);
    void GetBufferCount(); void GetBufferByIndex(); void ConvertToContiguousBuffer();
    void AddBuffer(IMFMediaBuffer buffer);
}

[ComImport, Guid("045fa593-8799-42b8-bc8d-8968c6453507"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMFMediaBuffer
{
    void Lock(out IntPtr data, out int max, out int current);
    void Unlock();
    void GetCurrentLength();
    void SetCurrentLength(int length);
}

[ComImport, Guid("3137f1cd-fe5e-4805-a5d8-fb477448cb3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMFSinkWriter
{
    void AddStream(IMFMediaType type, out int index);
    void SetInputMediaType(int index, IMFMediaType type, IMFAttributes parameters);
    void BeginWriting();
    void WriteSample(int index, IMFSample sample);
    void SendStreamTick(); void PlaceMarker(); void NotifyEndOfSegment(); void Flush();
    void DoFinalize();
}
