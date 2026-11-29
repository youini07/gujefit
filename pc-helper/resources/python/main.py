import sys
import runpy
import traceback

# Explicit imports to ensure PyInstaller bundles them
import ld_common
import charan_uploader
import charan_deleter
import charan_pid_sync
import charan_price_updater
import charan_bumper
import fruits_uploader
import fruits_category_mapper
import fruits_deleter
import fruits_bumper
import fruits_price_updater

def main():
    if len(sys.argv) < 2:
        print("Usage: main.exe <script_name> [args...]")
        sys.exit(1)
    
    script_name = sys.argv.pop(1)
    module_name = script_name.replace('.py', '')
    
    try:
        runpy.run_module(module_name, run_name='__main__')
    except Exception as e:
        error_msg = str(e)
        if "not online" in error_msg or "ConnectionRefusedError" in error_msg or "offline" in error_msg:
            error_msg = "LD플레이어가 실행되어 있지 않거나 연결할 수 없습니다. LD플레이어를 먼저 켜주세요."
        
        err_out = {"success": False, "error": error_msg, "detail": traceback.format_exc()}
        print("RESULT_JSON:" + __import__('json').dumps(err_out))
        sys.exit(1)

if __name__ == "__main__":
    main()
