import Swal from 'sweetalert2';

// 统一弹窗方法（必须在首次使用前定义）
export const showError = (message: string) =>
  Swal.fire({ icon: 'error', title: '错误', text: message });

export const showSuccess = (message: string) =>
  Swal.fire({
    icon: 'success',
    title: '成功',
    text: message,
    timer: 2000,
    showConfirmButton: false,
  });
