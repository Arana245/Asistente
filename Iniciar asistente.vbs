' Abre el asistente sin mostrar una ventana de consola.
Set fso = CreateObject("Scripting.FileSystemObject")
carpeta = fso.GetParentFolderName(WScript.ScriptFullName)
Set shell = CreateObject("WScript.Shell")
shell.CurrentDirectory = carpeta
shell.Run """" & carpeta & "\node_modules\electron\dist\electron.exe"" """ & carpeta & """", 0, False
